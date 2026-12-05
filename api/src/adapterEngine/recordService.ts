import { parseDate } from "./helpers/dates.js";
import { comparisons, literalText, type FilterOperator } from "./recordFilters.js";
import type { Value } from "./types.js";
import { createHash } from "node:crypto";
import { array, choice, integer, object, string, uuid, validateControl, type Schema } from "../lib/mcpControlSchema.js";

const pageFields = { feed_id: uuid, cursor: string(512), limit: integer(1, 100) };
export const searchFilterSchema = object({
  field: { ...string(48), pattern: "^[A-Za-z][A-Za-z0-9_]*$" },
  op: choice("in","contains", ...Object.keys(comparisons)),
  value: { anyOf: [array(string(128),32), string(256), { type: "number", minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }] },
}, ["field", "op", "value"]);
const typedSearch = object({ ...pageFields, limit: integer(1,500), sort:choice("observed_at","created_at"), since:string(40), until:string(40), q: string(256), binding_id: uuid, filters: array(searchFilterSchema, 8) });
export const recordInputs = {
  list: object(pageFields),
  search: typedSearch,
  fetch: object({ id: uuid }, ["id"]),
  reprocess: object({ feed_id: uuid, binding_id: uuid, request_id: uuid }, ["feed_id", "binding_id", "request_id"]),
};

export interface SearchFilter {
  field: string; op: FilterOperator | "in"; value: string | string[] | number;
}

export interface RecordPosition {
  // Immutable UTC creation time with all six PostgreSQL fractional digits.
  created_at: string;
  id: string;
}

export interface StoredAdapterRecord extends RecordPosition {
  observed_at?: string;
  owner_id: string;
  feed_id: string;
  feed_owner_id: string;
  binding_id: string;
  binding_owner_id: string;
  title: string;
  summary: string;
  fields?: Record<string, Value>;
  canonical_url?: string | null;
}

export interface RecordPageQuery {
  feedId?: string;
  bindingId?: string;
  sort?: "observed_at" | "created_at"; since?: string; until?: string;
  filters?: SearchFilter[];
  after?: RecordPosition;
  take: number;
}

export interface ReprocessRequest {
  feed_id: string;
  binding_id: string;
  request_id: string;
}

/** All operations select the current owner's record, feed and matching feed binding.
 * Page reads apply ownership and filters BEFORE the strict (created_at, id) DESC
 * keyset and take. Return null for an inaccessible feed filter, [] for an empty page.
 * Search uses the field projection of the binding pin. An exact total excludes the cursor boundary.
 */
export interface AdapterRecordStore {
  listRecords(ownerId: string, page: RecordPageQuery): Promise<StoredAdapterRecord[] | null>;
  searchRecords(ownerId: string, page: RecordPageQuery, q: string): Promise<StoredAdapterRecord[] | {rows: StoredAdapterRecord[]; total: number} | null>;
  getRecord(ownerId: string, id: string): Promise<StoredAdapterRecord | null>;
  // In one transaction check both parents and their relationship, including on replay.
  // Uniqueness is (owner, request_id). An identical retry returns accepted.
  requestReprocess(ownerId: string, request: ReprocessRequest): Promise<"accepted" | "not_found" | "conflict">;
}

// Only fixed, server-authored messages from this service may cross either transport.
export class RecordServiceError extends Error {
  constructor(readonly status: 400 | 401 | 404 | 409 | 413, message: string) { super(message); }
}

function checkInput(ownerId: string, schema: Schema, input: unknown) {
  if (!ownerId) throw new RecordServiceError(401, "User authentication required");
  try {
    validateControl(input, schema);
  } catch {
    throw new RecordServiceError(400, "Invalid adapter record arguments");
  }
}

const cursorSchema = object({ scope: string(64), id: uuid, created_at: {
  type: "string", maxLength: 27, pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{6}Z$",
} }, ["scope", "id", "created_at"]);

function readCursor(value: string, scope: string): RecordPosition {
  try {
    const bytes = Buffer.from(value, "base64url");
    if (bytes.toString("base64url") !== value) throw new Error();
    const parsed = JSON.parse(bytes.toString("utf8"));
    validateControl(parsed, cursorSchema);
    // Reject invalid calendar dates without reducing the store's cursor precision.
    const millis = parsed.created_at.slice(0, 23) + "Z";
    if (parsed.scope !== scope || new Date(millis).toISOString() !== millis) throw new Error();
    return { id: parsed.id, created_at: parsed.created_at };
  } catch {
    throw new RecordServiceError(400, "Invalid adapter record cursor");
  }
}

function project(row: StoredAdapterRecord, ownerId: string) {
  if (!row || row.owner_id !== ownerId || row.feed_owner_id !== ownerId || row.binding_owner_id !== ownerId) {
    throw new RecordServiceError(404, "Record not found");
  }
  return {
    id: row.id, created_at: row.created_at, feed_id: row.feed_id, binding_id: row.binding_id,
    title: row.title.slice(0, 500), summary: row.summary.slice(0, 2048),
  };
}

type PageInput = { sort?: "observed_at" | "created_at"; since?: string; until?: string; feed_id?: string; cursor?: string; limit?: number; q?: string; binding_id?: string; filters?: SearchFilter[] };

type PageRead = AdapterRecordStore["searchRecords"];
export async function recordPage(ownerId: string, input: PageInput, kind: "list" | "search" | "typed", read: PageRead) {
  checkInput(ownerId, kind === "typed" ? typedSearch : kind === "search" ? recordInputs.search : recordInputs.list, input);
  const q = input.q?.trim();
  const bindingId = input.binding_id?.toLowerCase();
  const filters = input.filters;
  for (const date of [input.since,input.until]) {
    if (date !== undefined && !parseDate(date.replace(/(\.\d{3})\d{1,3}(?=Z|[+-])/,"$1"))) {
      throw new RecordServiceError(400,"Invalid search date");
    }
  }
  if (input.since && input.until && Date.parse(input.since) > Date.parse(input.until)) throw new RecordServiceError(400,"Invalid search dates");
  if (filters?.length && !(input.feed_id || bindingId)) throw new RecordServiceError(400, "Filters require a feed or binding");
  if ((input.q !== undefined && !literalText(input.q)) || (kind !== "list" && !q && !filters?.length && !input.since && !input.until && !bindingId && !input.feed_id))
    throw new RecordServiceError(400, "Invalid search text");
  if (filters?.some(filter => typeof filter.value === "string" && !literalText(filter.value)))
    throw new RecordServiceError(400, "Invalid typed record filter");
  const feedId = input.feed_id?.toLowerCase();
  const limit = input.limit ?? 25;
  // The fingerprint binds a position to its owner and filters. Each read still checks ownership.
  const scopeParts = bindingId || filters ? ["typed-v1", ownerId, feedId, bindingId, q, filters] : ["records-v1", ownerId, feedId, q];
  if (input.sort) scopeParts.push(input.sort);
  if (input.since || input.until) scopeParts.push(input.since,input.until);
  const scope = createHash("sha256").update(JSON.stringify(scopeParts)).digest("hex");
  const query = { sort:input.sort,since:input.since,until:input.until,feedId, bindingId, filters, take: limit + 1, after: input.cursor === undefined ? undefined : readCursor(input.cursor, scope) };
  const result = await read(ownerId, query, q);
  if (result === null) throw new RecordServiceError(404, "Feed not found");
  const rows = Array.isArray(result) ? result : result.rows;
  if (rows.length > query.take) throw new Error("Adapter record store exceeded its page limit");
  const projected = rows.map(row => {
    if ((feedId && row.feed_id !== feedId) || (bindingId && row.binding_id !== bindingId)) throw new RecordServiceError(404, "Record not found");
    const record = project(row, ownerId);
    return kind === "typed" ? { ...record, fields: row.fields, observed_at:row.observed_at, canonical_url: row.canonical_url } : record;
  });
  const has_more = rows.length > limit;
  const records = projected.slice(0, limit);
  const last = records.at(-1);
  const position = input.sort === "observed_at" && last ? rows[records.length-1].observed_at : last?.created_at;
  const next_cursor = has_more ? Buffer.from(JSON.stringify({ scope, id: last.id, created_at: position })).toString("base64url") : null;
  return { records, has_more, next_cursor, ...(Array.isArray(result) ? {} : { total_count:result.total }) };
}

export function createRecordService(store: AdapterRecordStore) {
  return {
    listRecords: (ownerId: string, input: PageInput) => recordPage(ownerId, input, "list", (owner, query) => store.listRecords(owner, query)),
    searchRecords: (ownerId: string, input: PageInput) => recordPage(ownerId, input, "search", (owner, query, q) => store.searchRecords(owner, query, q)),
    async getRecord(ownerId: string, input: { id?: unknown }) {
      checkInput(ownerId, recordInputs.fetch, input);
      const id = (input.id as string).toLowerCase();
      const row = await store.getRecord(ownerId, id);
      if (row?.id !== id) throw new RecordServiceError(404, "Record not found");
      return project(row, ownerId);
    },
    async requestReprocess(ownerId: string, input: unknown) {
      checkInput(ownerId, recordInputs.reprocess, input);
      const { feed_id, binding_id, request_id } = input as ReprocessRequest;
      const request = { feed_id: feed_id.toLowerCase(), binding_id: binding_id.toLowerCase(), request_id: request_id.toLowerCase() };
      const result = await store.requestReprocess(ownerId, request);
      if (result === "not_found") throw new RecordServiceError(404, "Binding not found");
      if (result === "conflict") throw new RecordServiceError(409, "Request ID already used");
      if (result !== "accepted") throw new Error("Unexpected reprocess result");
      return { request_id: request.request_id, status: "accepted" };
    },
  };
}

export type AdapterRecordService = ReturnType<typeof createRecordService>;
