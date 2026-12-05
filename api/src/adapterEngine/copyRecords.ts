// Operator-only entry point. Never called by the API, worker or deployment.
import { Client, type ClientBase } from "pg";
import { limits } from "./limits.js";
import { listingLinkField, trackerField } from "./embeddedDestination.js";
import { redirectPolicy } from "./helpers/redirectPolicy.js";
import { coerce } from "./coerce.js";
import { normalizeNetwork } from "./network.js";
import { checkCopyTargets, lockRecordBinding, saveObservations, type Observation, type RecordBinding } from "./observations.js";
import { projectCurrent } from "./recordProjection.js";
import { checkJson } from "./schema.js";
import { identity, sourceField, usesListingResolver } from "./identity.js";
import type { Definition, Value } from "./types.js";

interface CopyMapping {
  table: string; ownerColumn: string; feedColumn: string; idColumn: string; dateColumn: string;
  columns: Record<string, string>; // source column -> declared field
}
type CopyMode = "dry-run" | "apply" | "rollback";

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
  if (!m || Object.keys(m).some(k => !["table","ownerColumn","feedColumn","idColumn","dateColumn","columns"].includes(k)) ||
      !m.columns || typeof m.columns !== "object" || Array.isArray(m.columns)) throw new Error("Invalid mapping");
  for (const name of [m.table,m.ownerColumn,m.feedColumn,m.idColumn,m.dateColumn]) identifier(name);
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
async function copy(c: ClientBase, owner: string, binding: RecordBinding, raw: unknown) {
  const m = validateMapping(raw, binding);
  const args = [owner, binding.binding_id];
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
  await c.query(`DECLARE copy_rows NO SCROLL CURSOR FOR SELECT left(${identifier(m.idColumn)}::text,1025) AS input,
    ${identifier(m.dateColumn)}::timestamptz::text AS observed_at,${projection}
    FROM ONLY ${table} WHERE ${identifier(m.ownerColumn)}=$1 AND ${identifier(m.feedColumn)}=$2 LIMIT 5001`, [owner,binding.feed_id]);
  const tracker = trackerField(def);
  const canonical = copyCanonicalMatcher(def);
  const policy = def.network && normalizeNetwork(def.network);
  const keys = def.identity.fields ?? [sourceField(def)];
  const seen = new Set<string>();
  // A mapping with many list columns can be much wider than a scalar row.
  const rowChars = columns.reduce((sum, column) => sum + column.cap + 1, 0);
  const batchSize = Math.max(1, Math.min(25, Math.floor(limits.outputChars / rowChars)));
  let inserted = 0;
  while (true) {
    const { rows } = await c.query(`FETCH FORWARD ${batchSize} FROM copy_rows`);
    if (!rows.length) break;
    const batch: Observation[] = rows.map(row => {
      const inputId = m.table + "/" + row.input;
      if (!row.input || inputId.length > 1024 || seen.has(inputId) || seen.size >= 5000)
        throw new Error("Invalid, duplicate or excessive source rows");
      seen.add(inputId);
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
      if (!complete && !def.identity.source) throw new Error("Missing identity fields");
      return { fields: values, identityKey: complete ? identity(keys, values) : null, inputId, cardIndex: 0,
        observedAt: row.observed_at, copiedCanonicalUrl: canonical?.(values) };
    });
    const saved = await saveObservations(c, owner, binding, batch, true);
    await checkCopyTargets(c, owner, binding.binding_id, saved.keys);
    await projectCurrent(c, owner, binding, saved.keys, { publishArticles: false });
    inserted += saved.count;
  }
  const total = await c.query(`SELECT 1 FROM adapter_record_observations WHERE user_id=$1 AND binding_id=$2
    AND copied OFFSET 5000 LIMIT 1`, args);
  if (total.rowCount) throw new Error("Copy exceeds binding limit");
  return { matched: seen.size, inserted };
}

async function rollbackCopy(c: ClientBase, owner: string, binding: RecordBinding) {
  const args = [owner,binding.binding_id,binding.feed_id];
  const { rows } = await c.query(`SELECT o.identity_key FROM adapter_record_observations o JOIN adapter_records r
    ON r.id=o.current_record_id AND r.user_id=o.user_id AND r.binding_id=o.binding_id AND r.feed_id=$3
    WHERE o.user_id=$1 AND o.binding_id=$2 AND o.copied LIMIT 5001`, args);
  if (rows.length > 5000) throw new Error("Copy rollback exceeds limit");
  for (let i = 0; i < rows.length; i += 25) {
    const keys = rows.slice(i, i + 25).map(o => o.identity_key);
    await projectCurrent(c, owner, binding, keys, { publishArticles: false, restoreLive: true });
  }
  // After restoring surviving live heads, only copy-only records still point at copied observations.
  await c.query(`DELETE FROM adapter_records r USING adapter_record_observations o
    WHERE o.user_id=$1 AND o.binding_id=$2 AND o.copied AND r.id=o.current_record_id
      AND r.user_id=o.user_id AND r.binding_id=o.binding_id AND r.feed_id=$3 AND r.article_id IS NULL`, args);
  const result = await c.query("DELETE FROM adapter_record_observations WHERE user_id=$1 AND binding_id=$2 AND copied", args.slice(0,2));
  return { removed: result.rowCount };
}

export async function copyAdapterRecords(client: ClientBase, owner: string, bindingId: string, mode: CopyMode, mapping?: unknown) {
  if (!["dry-run","apply","rollback"].includes(mode)) throw new Error("Invalid copy mode");
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  try {
    await client.query("SET LOCAL statement_timeout='10s'");
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    const binding = await lockRecordBinding(client, owner, bindingId);
    const result = mode === "rollback" ? await rollbackCopy(client, owner, binding) : await copy(client, owner, binding, mapping);
    await client.query(mode === "dry-run" ? "ROLLBACK" : "COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function runOperatorCopy(owner: string, binding: string, mode: CopyMode, mapping?: unknown) {
  const client = new Client({ connectionTimeoutMillis: 5000 });
  await client.connect();
  try { return await copyAdapterRecords(client, owner, binding, mode, mapping); }
  finally { await client.end(); }
}
