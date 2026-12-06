import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { getPool } from "../lib/db.js";
import { importDiff, legacyPlan, saveLegacyPlans } from "../recapModules/preview.js";
import { RecapStore, write } from "../recapModules/store.js";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
class PlanChanged extends Error {}
const publicModuleKeys = new Set(["main", "research", "youtube", "podcasts", "predictions", "weather", "markets", "cited_images"]);

export async function migrateLegacyRecaps(expectedDigest?: string) {
  const db = getPool();
  const {rows} = await db.query<{user_id: string}>(`
    SELECT p.user_id FROM profiles p WHERE NOT EXISTS
      (SELECT 1 FROM recap_editions e WHERE e.user_id=p.user_id) ORDER BY p.user_id COLLATE "C"`);
  const accounts = [];
  const candidates: {owner: string; digest: string}[] = [];
  const fullPlan = createHash("sha256").update("[");
  for (const {user_id} of rows) {
    const plan = await legacyPlan(new RecapStore(user_id, db));
    if (candidates.length) fullPlan.update(",");
    fullPlan.update(JSON.stringify([user_id, plan.plans]));
    candidates.push({owner: user_id, digest: hash(plan.plans)});
    const diffs = await importDiff(user_id, plan);
    let custom = 0;
    const editions = plan.plans.map(({edition, modules}, i) => {
      const {key, enabled, schedule, email_enabled, deduplicate, period_mode} = edition;
      let section = 0;
      return {
        key: key === "morning" || key === "evening" ? key : "custom_" + ++custom,
        enabled, schedule, email_enabled, deduplicate, period_mode,
        has_custom_prompt: !!plan.prefs.recaps?.[key]?.customPrompt?.trim(),
        prompt_diff: {empty: !diffs[i].diff, characters: Array.from(diffs[i].diff).length},
        modules: modules.map(m => ({
          key: publicModuleKeys.has(m.key) ? m.key : "section_" + ++section,
          kind: m.kind, renderer: m.renderer, placement: m.placement, enabled: m.enabled,
          location_count: m.widget_config && "locations" in m.widget_config ? m.widget_config.locations.length : 0,
          ticker_count: m.widget_config && "tickers" in m.widget_config ? m.widget_config.tickers.length : 0,
        })),
      };
    });
    accounts.push({account: "account_" + (accounts.length + 1), editions});
  }
  const plan_digest = fullPlan.update("]").digest("hex");
  if (expectedDigest !== undefined) {
    if (expectedDigest !== plan_digest) throw new PlanChanged();
    for (const candidate of candidates) {
      await write(candidate.owner, "migration", async store => {
        if ((await store.editions()).length) throw new PlanChanged();
        const {plans} = await legacyPlan(store);
        if (hash(plans) !== candidate.digest) throw new PlanChanged();
        await saveLegacyPlans(store, plans);
      }, db);
    }
  }
  return {mode: expectedDigest === undefined ? "dry_run" : "apply", accounts, plan_digest};
}

async function main() {
  let digest: string | undefined;
  try {
    const {values} = parseArgs({options: {apply: {type: "boolean"}, "plan-digest": {type: "string"}}});
    digest = values["plan-digest"];
    if (values.apply ? !/^[0-9a-f]{64}$/.test(digest ?? "") : digest !== undefined) throw new Error();
  } catch {
    console.error("Usage: migrateLegacyRecaps.js [--apply --plan-digest <64 lowercase hex digits>]");
    process.exitCode = 2;
    return;
  }
  try {
    console.info(JSON.stringify(await migrateLegacyRecaps(digest)));
  } catch (error) {
    const stale = error instanceof PlanChanged;
    console.error(stale ? "Migration plan changed. Run a fresh dry run." : "Migration failed. Check database access and legacy settings.");
    process.exitCode = stale ? 3 : 1;
  } finally {
    await getPool().end();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
