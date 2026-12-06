import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { insertEdition, insertModule, updateModule } from "../../recapModules/service.js";
import { write } from "../../recapModules/store.js";
import { repairRecapWidgetPlacement } from "../repairRecapWidgetPlacement.js";

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("repair imported recap widget placement", () => {
  let pool: Pool;
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { pool = db; });

  it("previews only untouched imports and records one reversible update per eligible module", async () => {
    const owner = "fixture-owner";
    await pool.query("INSERT INTO profiles(user_id) VALUES ($1)", [owner]);
    const modules = await write(owner, "migration", async store => {
      const edition = await insertEdition(store, { key: "sample", label: "Sample" }, "migration");
      // Use the original import creation path and its revision metadata.
      const add = (key: string, actor: "ui" | "migration" = "migration") => insertModule(store, edition.id,
        { key, title: "Forecast", kind: "data_widget", renderer: "weather", placement: "header", widget_config: { locations: [] } }, actor);
      const imported = await add("weather");
      const markets = await insertModule(store, edition.id, { key: "markets", title: "Markets", kind: "data_widget",
        renderer: "markets", enabled: false, placement: "header", widget_config: { tickers: [] } }, "migration");
      await add("manual", "ui");
      const edited = await add("edited");
      const history = await add("history");
      await store.audit(edition.id, history.id, "update_module", history, history, "ui");
      return { imported, markets, edited };
    }, pool);
    await updateModule(owner, modules.edited.id, { title: "Edited forecast" }, 1, "ui", pool);

    const report = vi.fn();
    expect(await repairRecapWidgetPlacement(pool, undefined, report)).toEqual({ matched: 2, updated: 0, skipped: 0 });
    expect(report.mock.calls.map(([line]) => JSON.parse(line))).toEqual(expect.arrayContaining([
      { edition_key: "sample", module_key: "weather" }, { edition_key: "sample", module_key: "markets" },
    ]));
    expect(await repairRecapWidgetPlacement(pool, true, report)).toEqual({ matched: 2, updated: 2, skipped: 0 });
    expect(await repairRecapWidgetPlacement(pool, true, report)).toEqual({ matched: 0, updated: 0, skipped: 0 });
    for (const original of [modules.imported, modules.markets]) {
      const revisions = await pool.query("SELECT before,after,actor FROM recap_module_revisions WHERE module_id=$1 AND action='update_module'", [original.id]);
      expect(revisions.rows).toEqual([{ before: expect.objectContaining({ version: 1, placement: "header" }),
        after: expect.objectContaining({ version: 2, placement: "after_body", widget_config: original.widget_config,
          position: original.position, enabled: original.enabled }), actor: "migration" }]);
    }
    const remaining = await pool.query("SELECT key, version FROM recap_modules WHERE placement='header' ORDER BY key");
    expect(remaining.rows).toEqual([{ key: "edited", version: 2 }, { key: "history", version: 1 }, { key: "manual", version: 1 }]);
  });
});
