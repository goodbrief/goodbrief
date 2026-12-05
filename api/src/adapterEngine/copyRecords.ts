// Operator-only entry point. Never called by the API, worker or deployment.
import { Client, type ClientBase } from "pg";
import { limits, listingLimits } from "./limits.js";
import { listingLinkField, trackerField } from "./embeddedDestination.js";
import { redirectPolicy } from "./helpers/redirectPolicy.js";
import { coerce } from "./coerce.js";
import { normalizeNetwork } from "./network.js";
import { lockRecordBinding, saveObservations, type Observation, type RecordBinding } from "./observations.js";
import { latestIssueChild, listingParents, recordArticleGuard } from "./persistence.js";
import { attachIssueCopies, indexLegacyIssueChildren } from "./issueCopy.js";
import { projectCurrent } from "./recordProjection.js";
import { checkJson } from "./schema.js";
import { identity, sourceField, usesListingResolver } from "./identity.js";
import type { Definition, Value } from "./types.js";

interface CopyMapping {
  table: string; ownerColumn: string; feedColumn: string; idColumn: string; dateColumn: string;
  fallbackIdentityColumn?: string;
  columns: Record<string, string>; // source column -> declared field
}
type CopyMode = "dry-run" | "apply" | "rollback";

export class CopyReaderLimitError extends Error {
  constructor() {
    super(`Copy would leave more than ${listingLimits.records} listings. Use --allow-reader-overflow to accept the reader outage.`);
  }
}

export function copyCanonicalMatcher(def: Definition) {
  if (!usesListingResolver(def)) return;
  const linkField = listingLinkField(def);
  const resolver = redirectPolicy(def.resolveLinks.params, "/resolveLinks/params", def.network);
  if (!linkField || resolver.mode !== "chain" || !resolver.requireCanonical) return;
  return (fields: Record<string, Value>) => {
    const link = fields[linkField], id = fields.listingId;
    if (typeof link !== "string" || (typeof id !== "string" && typeof id !== "number")) return;
    if (resolver.embeddedPrefix && link.startsWith(resolver.embeddedPrefix)) return;
    const destination = resolver.destination(link);
    if (!(destination instanceof URL)) return;
    const match = resolver.canonical(destination);
    // The mapped URL was normalized by coerce. Compare the full value, including any query or fragment.
    if (match?.id === String(id) && match.canonicalUrl === link) return match.canonicalUrl;
  };
}

function identifier(value: unknown) {
  if (typeof value !== "string" || !/^[a-z_][a-z0-9_]{0,62}$/.test(value)) throw new Error("Invalid mapping identifier");
  return '"' + value + '"';
}
function validateMapping(raw: unknown, binding: RecordBinding) {
  checkJson(raw, "", 3, 80, 128);
  const m = raw as CopyMapping;
  if (!m || Object.keys(m).some(k => !["table","ownerColumn","feedColumn","idColumn","dateColumn","fallbackIdentityColumn","columns"].includes(k)) ||
      !m.columns || typeof m.columns !== "object" || Array.isArray(m.columns)) throw new Error("Invalid mapping");
  for (const name of [m.table,m.ownerColumn,m.feedColumn,m.idColumn,m.dateColumn]) identifier(name);
  if (m.fallbackIdentityColumn !== undefined) identifier(m.fallbackIdentityColumn);
  const entries = Object.entries(m.columns);
  const names = new Set(entries.map(([, field]) => field));
  if (!entries.length || entries.length > 64 || names.size !== entries.length) throw new Error("Invalid field mapping");
  for (const [column, name] of entries) {
    identifier(column);
    if (!binding.definition.fields.some(f => f.name === name)) throw new Error("Unknown mapped field");
  }
  return m;
}

// Keep import provenance separate so rollback can identify every imported current record.
// Live observations appended later keep their history and take precedence on rollback.
async function copy(c: ClientBase, owner: string, binding: RecordBinding, raw: unknown, maxRows: number, existing: number) {
  const m = validateMapping(raw, binding);
  const table = "public." + identifier(m.table);
  const relation = await c.query("SELECT 1 FROM pg_class WHERE oid=to_regclass($1) AND relkind='r'", [table]);
  if (!relation.rowCount) throw new Error("Expected a public base table");
  const def = binding.definition;
  const columns = Object.entries(m.columns).map(([column, name]) => {
    const field = def.fields.find(f => f.name === name);
    const list = field.type === "urlList" || field.type === "textList";
    const structured = list || field.type === "money";
    const cap = list ? limits.bodyBytes : structured ? 2 * limits.value + 2 : limits.value;
    return { column, field, structured, cap };
  });
  // Bound each projected scalar before sending data to the client. Identifier syntax
  // comes only from the local operator mapping. Every owner/feed comparison is bound.
  const projection = columns.map(({ column, structured, cap }, i) => {
    const source = structured ? `to_jsonb(${identifier(column)})` : identifier(column);
    return `left(${source}::text,${cap + 1}) AS c${i}`;
  }).join(",");
  // PostgreSQL owns the cross-batch uniqueness index, including on a replay.
  await c.query("CREATE TEMP TABLE copy_seen (digest bytea PRIMARY KEY, fallback bytea UNIQUE) ON COMMIT DROP");
  const fallbackColumn = m.fallbackIdentityColumn ? `left(${identifier(m.fallbackIdentityColumn)}::text,1025)` : "NULL";
  await c.query(`DECLARE copy_rows NO SCROLL CURSOR FOR SELECT left(${identifier(m.idColumn)}::text,1025) AS input, ${fallbackColumn} AS fallback,
    ${identifier(m.dateColumn)}::timestamptz::text AS observed_at,${projection}
    FROM ONLY ${table} WHERE ${identifier(m.ownerColumn)}=$1 AND ${identifier(m.feedColumn)}=$2 LIMIT $3`, [owner,binding.feed_id,maxRows + 1]);
  const issue = binding.publish_mode === "issue";
  if (issue) await indexLegacyIssueChildren(c, owner, binding);
  const tracker = trackerField(def);
  const canonical = copyCanonicalMatcher(def);
  const policy = def.network && normalizeNetwork(def.network);
  const keys = def.identity.fields ?? [sourceField(def)];
  // A mapping with many list columns can be much wider than a scalar row.
  const idAndDateChars = 1025 + (m.fallbackIdentityColumn ? 1025 : 0) + 64;
  const rowChars = columns.reduce((sum, column) => sum + column.cap + 1, idAndDateChars);
  const batchSize = Math.max(1, Math.min(limits.items, Math.floor(limits.outputChars / rowChars)));
  let matched = 0, inserted = 0;
  while (true) {
    const { rows } = await c.query(`FETCH FORWARD ${batchSize} FROM copy_rows`);
    if (!rows.length) break;
    matched += rows.length;
    if (matched > maxRows) throw new Error("Source exceeds copy ceiling");
    const batch: Observation[] = rows.map(row => {
      const inputId = m.table + "/" + row.input;
      if (!row.input || inputId.length > 1024)
        throw new Error("Invalid source row ID");
      const values: Record<string, Value> = Object.create(null);
      for (const [i, { field, structured, cap }] of columns.entries()) {
        const cell = row["c" + i];
        if (cell === null) continue;
        // PostgreSQL scalar text output uses a decimal point regardless of the extraction locale.
        if (cell.length > cap) throw new Error("Oversized mapped field " + field.name);
        const raw = structured ? JSON.parse(cell) : cell;
        const value = coerce({ ...field, locale: "en-US", derive: undefined }, raw, policy, undefined, true, tracker);
        if (value === undefined) throw new Error("Invalid mapped field " + field.name);
        values[field.name] = value;
      }
      const complete = keys.every(k => Object.hasOwn(values, k));
      let fallbackIdentity: Observation["fallbackIdentity"];
      if (!complete) {
        if (!m.fallbackIdentityColumn) throw new Error("Missing identity fields");
        if (!row.fallback?.trim() || row.fallback.length > 1024) throw new Error("Invalid fallback identity");
        fallbackIdentity = [m.table, m.fallbackIdentityColumn, row.fallback];
      }
      const identityKey = complete ? identity(keys, values) : null;
      return { fields: values, identityKey, inputId, cardIndex: 0, fallbackIdentity,
        observedAt: row.observed_at, copiedCanonicalUrl: complete ? canonical?.(values) : undefined };
    });
    const unique = await c.query(`INSERT INTO pg_temp.copy_seen
      SELECT sha256(convert_to(input,'UTF8')),sha256(convert_to(fallback,'UTF8'))
      FROM unnest($1::text[],$2::text[]) ids(input,fallback) ON CONFLICT DO NOTHING`,
      [batch.map(o => o.inputId), batch.map(o => o.fallbackIdentity?.[2])]);
    if (unique.rowCount !== batch.length) throw new Error("Duplicate source row ID or fallback identity");
    const saved = await saveObservations(c, owner, binding, batch, true);
    inserted += saved.count;
    if (existing + inserted > maxRows) throw new Error("Binding exceeds copy ceiling");
    const standalone = issue ? await attachIssueCopies(c, owner, binding, saved.keys, true) : saved.keys;
    await projectCurrent(c, owner, binding, standalone, { publishArticles: false });
  }
  return { matched, inserted };
}

interface CopiedRow { id: string; current_record_id: string | null; identity_key: string | null; displaced: boolean }

// A displaced projection can include an inherited verified link or predate observation capture.
async function restoreHeads(c: ClientBase, owner: string, binding: RecordBinding, heads: CopiedRow[]) {
  const scope = [owner, binding.binding_id, binding.feed_id];
  const displaced = heads.filter(row => row.displaced);
  if (displaced.length) {
    await c.query(`UPDATE adapter_record_observations SET current_record_id=NULL
      WHERE user_id=$1 AND binding_id=$2 AND copied AND id=ANY($3::uuid[])`,
      [owner, binding.binding_id, displaced.map(row => row.id)]);
    await c.query(`WITH previous AS MATERIALIZED (
      SELECT id,identity_key,copy_live_head AS head FROM adapter_records WHERE user_id=$1 AND binding_id=$2
        AND feed_id=$3 AND id=ANY($4::uuid[]) AND copy_live_head IS NOT NULL
    ), restored AS (
      UPDATE adapter_records r SET fields=p.head->'fields',observed_at=(p.head->>'observed_at')::timestamptz,
        copy_live_head=NULL FROM previous p WHERE r.id=p.id RETURNING r.id
    ) UPDATE adapter_record_observations o SET current_record_id=p.id FROM previous p JOIN restored USING(id)
      WHERE o.user_id=$1 AND o.binding_id=$2 AND NOT o.copied AND o.identity_key=p.identity_key
        AND o.id=(p.head->>'observation_id')::uuid`, [...scope, displaced.map(row => row.current_record_id)]);
  }
  // Live deliveries may have arrived since apply, while the newer copied head was visible.
  if (binding.publish_mode !== "issue") {
    await projectCurrent(c, owner, binding, heads.map(row => row.identity_key), { publishArticles: false, restoreLive: true });
  }
  // Use the surviving pointers as a bounded primary-key list. During a large import
  // planner statistics can still describe an almost empty binding.
  const { rows: copyOnly } = await c.query(`SELECT current_record_id FROM adapter_record_observations
    WHERE user_id=$1 AND binding_id=$2 AND copied AND id=ANY($3::uuid[]) AND current_record_id IS NOT NULL`,
    [owner, binding.binding_id, heads.map(row => row.id)]);
  if (copyOnly.length) {
    await c.query(`DELETE FROM adapter_records WHERE user_id=$1 AND binding_id=$2 AND feed_id=$3
      AND article_id IS NULL AND id=ANY($4::uuid[])`, [...scope, copyOnly.map(row => row.current_record_id)]);
  }
}

async function rollbackCopy(c: ClientBase, owner: string, binding: RecordBinding) {
  const args = [owner, binding.binding_id];
  await c.query(`DECLARE copied_rows NO SCROLL CURSOR FOR SELECT o.id,o.current_record_id,o.identity_key,
    r.displaced FROM adapter_record_observations o LEFT JOIN LATERAL (
      SELECT user_id,binding_id,feed_id,copy_live_head IS NOT NULL AS displaced FROM adapter_records WHERE id=o.current_record_id LIMIT 1
    ) r ON r.user_id=o.user_id AND r.binding_id=o.binding_id AND r.feed_id=$3
    WHERE o.user_id=$1 AND o.binding_id=$2 AND o.copied`, [...args, binding.feed_id]);
  let removed = 0;
  while (true) {
    const { rows } = await c.query<CopiedRow>("FETCH FORWARD 100 FROM copied_rows");
    if (!rows.length) break;
    const heads = rows.filter(row => row.current_record_id);
    if (heads.length) await restoreHeads(c, owner, binding, heads);
    const result = await c.query(`DELETE FROM adapter_record_observations WHERE user_id=$1 AND binding_id=$2
      AND copied AND current_record_id IS NULL AND id=ANY($3::uuid[])`, [...args, rows.map(row => row.id)]);
    if (result.rowCount !== rows.length) throw new Error("Cannot remove a projected observation");
    removed += result.rowCount;
  }
  return { removed };
}

export async function copyAdapterRecords(client: ClientBase, owner: string, bindingId: string, mode: CopyMode, mapping?: unknown, maxRows = 100_000, allowReaderOverflow = false) {
  if (!["dry-run","apply","rollback"].includes(mode)) throw new Error("Invalid copy mode");
  if (!Number.isSafeInteger(maxRows) || maxRows < 1 || !Number.isSafeInteger(maxRows + 1)) throw new Error("Invalid copy ceiling");
  // Take the binding lock before reading history. At READ COMMITTED a delivery that
  // finished while we waited is visible. DECLARE fixes the source snapshot for every FETCH.
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  try {
    await client.query("SET LOCAL statement_timeout='30s'");
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    const binding = await lockRecordBinding(client, owner, bindingId);
    const { rows: [counts] } = await client.query(`SELECT count(*) FROM (
      SELECT FROM adapter_record_observations WHERE user_id=$1 AND binding_id=$2 AND copied LIMIT $3
    ) copied`, [owner, bindingId, maxRows + 1]);
    const existing = Number(counts.count);
    if (existing > maxRows) throw new Error("Binding exceeds copy ceiling");
    const result = mode === "rollback" ? await rollbackCopy(client, owner, binding) : await copy(client, owner, binding, mapping, maxRows, existing);
    if (mode !== "rollback" && binding.definition.view?.listing && !allowReaderOverflow) {
      // Count visible heads after projection, while the binding is still locked.
      // Older issue children and repeated sightings do not consume reader rows.
      const overflow = await client.query(`SELECT 1 FROM ${listingParents}
        WHERE b.user_id=$1 AND b.id=$2 AND ${recordArticleGuard} AND ${latestIssueChild}
        LIMIT 1 OFFSET $3`, [owner, bindingId, listingLimits.records]);
      if (overflow.rowCount) throw new CopyReaderLimitError();
    }
    await client.query(mode === "dry-run" ? "ROLLBACK" : "COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function runOperatorCopy(owner: string, binding: string, mode: CopyMode, mapping?: unknown, maxRows?: number, allowReaderOverflow = false) {
  const client = new Client({ connectionTimeoutMillis: 5000 });
  await client.connect();
  try { return await copyAdapterRecords(client, owner, binding, mode, mapping, maxRows, allowReaderOverflow); }
  finally { await client.end(); }
}
