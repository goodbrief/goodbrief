import { createHash } from "node:crypto";
import { integer, object, string, uuid, validateControl, type Schema } from "../lib/mcpControlSchema.js";

const pageFields = { feed_id: uuid, cursor: string(512), limit: integer(1, 100) };
export const recordInputs = {
  list: object(pageFields),
  search: object({ ...pageFields, q: { ...string(256), minLength: 1 } }, ["q"]),
  fetch: object({ id: uuid }, ["id"]),
  reprocess: object({ feed_id: uuid, binding_id: uuid, request_id: uuid }, ["feed_id", "binding_id", "request_id"]),
};

export interface RecordPosition {
  // Immutable UTC creation time with all six PostgreSQL fractional digits.
  created_at: string;
  id: string;
}

export interface StoredAdapterRecord extends RecordPosition {
  owner_id: string;
  feed_id: string;
  feed_owner_id: string;
  binding_id: string;
  binding_owner_id: string;
  title: string;
  summary: string;
}

export interface RecordPageQuery {
  feedId?: string;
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
 * Use bounded, indexed reads. Search matches case-insensitive literal text in title and summary only.
 */
export interface AdapterRecordStore {
  listRecords(ownerId: string, page: RecordPageQuery): Promise<StoredAdapterRecord[] | null>;
  searchRecords(ownerId: string, page: RecordPageQuery, q: string): Promise<StoredAdapterRecord[] | null>;
  getRecord(ownerId: string, id: string): Promise<StoredAdapterRecord | null>;
  // In one transaction check both parents and their relationship, including on replay.
  // Uniqueness is (owner, request_id). An identical retry returns accepted.
  requestReprocess(ownerId: string, request: ReprocessRequest): Promise<"accepted" | "not_found" | "conflict">;
}

// Only fixed, server-authored messages from this service may cross either transport.
export class RecordServiceError extends Error {
  constructor(readonly status: 400 | 401 | 404 | 409, message: string) { super(message); }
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

type PageInput = { feed_id?: string; cursor?: string; limit?: number; q?: string };

export function createRecordService(store: AdapterRecordStore) {
  async function page(ownerId: string, input: PageInput, search: boolean) {
    checkInput(ownerId, search ? recordInputs.search : recordInputs.list, input);
    const q = input.q?.trim();
    if (search && (!q || q.includes("\0"))) throw new RecordServiceError(400, "Invalid search text");
    const feedId = input.feed_id?.toLowerCase();
    const limit = input.limit ?? 25;
    // The fingerprint binds a position to its owner and filters. Each read still checks ownership.
    const scope = createHash("sha256").update(JSON.stringify(["records-v1", ownerId, feedId, q])).digest("hex");
    const query = { feedId, take: limit + 1, after: input.cursor === undefined ? undefined : readCursor(input.cursor, scope) };
    const rows = search ? await store.searchRecords(ownerId, query, q) : await store.listRecords(ownerId, query);
    if (rows === null) throw new RecordServiceError(404, "Feed not found");
    if (rows.length > query.take) throw new Error("Adapter record store exceeded its page limit");
    const projected = rows.map(row => {
      if (feedId && row.feed_id !== feedId) throw new RecordServiceError(404, "Record not found");
      return project(row, ownerId);
    });
    const has_more = rows.length > limit;
    const records = projected.slice(0, limit);
    const last = records.at(-1);
    const next_cursor = has_more ? Buffer.from(JSON.stringify({ scope, id: last.id, created_at: last.created_at })).toString("base64url") : null;
    return { records, has_more, next_cursor };
  }

  return {
    listRecords: (ownerId: string, input: PageInput) => page(ownerId, input, false),
    searchRecords: (ownerId: string, input: PageInput) => page(ownerId, input, true),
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
