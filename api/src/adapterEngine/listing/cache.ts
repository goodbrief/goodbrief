import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { RecordServiceError } from "../recordService.js";
import { canonicalJson } from "../canonicalJson.js";

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export function representation(value: unknown, scope: unknown) {
  const body = JSON.stringify(value);
  return { body, etag: '"' + digest(canonicalJson(scope) + "\n" + body) + '"' };
}

// Callers hold a shared lock on the binding until the snapshot is published.
// Fixed slots bound storage even when a reader submits a new filter every time.
export async function cachedView(c: PoolClient, owner: string, binding: string, version: string,
  revision: string, request: unknown, compute: () => Promise<unknown>) {
  const key = digest(canonicalJson(["view-cache-v1", owner, binding, version, request]));
  const slot = parseInt(key.slice(0, 2), 16) % 64;
  const args = [owner, binding, slot, key, revision];
  const cached = await c.query<{ body: string }>(`SELECT body FROM adapter_view_cache
    WHERE user_id=$1 AND binding_id=$2 AND slot=$3 AND cache_key=$4 AND revision=$5`, args);
  const body = cached.rows[0]?.body ?? JSON.stringify(await compute());
  const bytes = Buffer.byteLength(body);
  if (bytes > 8 * 1024 * 1024) throw new RecordServiceError(413,"Narrow the listing filters or reduce the page size");
  if (!cached.rowCount && bytes <= 512 * 1024) {
    await c.query(`INSERT INTO adapter_view_cache(user_id,binding_id,slot,cache_key,revision,body) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (user_id,binding_id,slot) DO UPDATE SET cache_key=excluded.cache_key,revision=excluded.revision,body=excluded.body`, [...args, body]);
  }
  return { body, etag: '"' + digest(key + "\n" + revision + "\n" + body) + '"' };
}
