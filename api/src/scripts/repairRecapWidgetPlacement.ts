import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Pool } from "pg";
import { updateModule } from "../recapModules/service.js";
import { RecapModuleError } from "../recapModules/types.js";

type Candidate = { id: string; user_id: string; edition_key: string; module_key: string };

export async function repairRecapWidgetPlacement(pool: Pool, apply = false, report = console.info) {
  let cursor: string | null = null;
  const counts = { matched: 0, updated: 0, skipped: 0 };
  for (;;) {
    const { rows } = await pool.query<Candidate>(`
      SELECT m.id, m.user_id, e.key AS edition_key, m.key AS module_key
      FROM recap_modules m JOIN recap_editions e ON e.id=m.edition_id AND e.user_id=m.user_id
      WHERE ($1::uuid IS NULL OR m.id > $1) AND m.version=1 AND m.placement='header'
        AND m.kind='data_widget' AND m.renderer IN ('weather','markets')
        AND (SELECT count(*)=1 AND bool_and(r.actor='migration' AND r.action='create_module')
             FROM recap_module_revisions r
             WHERE r.user_id=m.user_id AND r.edition_id=m.edition_id AND r.module_id=m.id)
      ORDER BY m.id LIMIT 100`, [cursor]);
    if (!rows.length) break;
    for (const row of rows) {
      counts.matched++;
      report(JSON.stringify({ edition_key: row.edition_key, module_key: row.module_key }));
      if (!apply) continue;
      try {
        await updateModule(row.user_id, row.id, { placement: "after_body" }, 1, "migration", pool);
        counts.updated++;
      } catch (error) {
        // A concurrent edit or deletion wins the owner lock and version check.
        if (!(error instanceof RecapModuleError && ["conflict", "not_found"].includes(error.code))) throw error;
        counts.skipped++;
      }
    }
    cursor = rows[rows.length - 1].id;
  }
  return counts;
}

async function main() {
  const { values } = parseArgs({ options: { apply: { type: "boolean" } } });
  const pool = new Pool({ max: 2 }); // Use the operator's standard PG* connection settings.
  try {
    console.info(JSON.stringify(await repairRecapWidgetPlacement(pool, values.apply)));
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(() => {
    console.error("Recap widget repair failed. Check PG connection settings and permissions. Only --apply enables writes.");
    process.exitCode = 1;
  });
}
