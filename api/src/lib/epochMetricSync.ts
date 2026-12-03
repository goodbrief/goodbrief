import type { MetricStory } from "./metricProgress.js";
import { getPool } from "./db.js";
import { EPOCH_DIMENSIONS, EPOCH_TIMELINES_URL, fetchEpochITPower } from "./epochMetric.js";
import { normalizeMetricDimensions } from "./metricStory.js";

/** Explicit dataset adapter. Never selected by story name or prompt keywords. */
export async function syncEpochMetric(story: MetricStory) {
  const dimensions = normalizeMetricDimensions(story.metric_config?.dimensions);
  if (story.metric_config?.unit !== "GW" || !dimensions.length || dimensions.some(d => !EPOCH_DIMENSIONS.includes(d))) {
    throw new Error("Epoch IT-power tracking requires GW and supported location dimensions");
  }
  const snapshot = await fetchEpochITPower();
  const client = await getPool().connect();
  let added = 0, updated = 0;
  try {
    await client.query("BEGIN");
    // Serializes manual/cron syncs so the same snapshot cannot be inserted twice.
    const owner=await client.query("SELECT id FROM stories WHERE id = $1 AND user_id = $2 FOR UPDATE", [story.id, story.user_id]);
    if(!owner.rowCount)throw new Error('Story not found');
    if(story.run_id){
      const valid=await client.query("SELECT s.id FROM stories s JOIN story_runs r ON r.story_id=s.id AND r.user_id=s.user_id WHERE s.id=$1 AND s.user_id=$2 AND s.config_version=$3 AND r.id=$4 AND r.lease_token=$5 AND r.status='running' AND r.lease_until>now()",[story.id,story.user_id,story.config_version,story.run_id,story.lease_token]);
      if(!valid.rowCount)throw new Error('Story check superseded');
    }
    for (const dimension of dimensions) {
      const { rows } = await client.query(
        "SELECT id, value FROM story_metric_values WHERE story_id=$1 AND user_id=$2 AND dimension=$3 AND recorded_at=$4::date AND dataset_key=$5",
        [story.id, story.user_id, dimension, snapshot.observationDate, story.dataset_key || "main"],
      );
      const value = snapshot.totals[dimension];
      const notes = `Epoch AI dated IT power (MW), summed for each site's latest observation on or before ${snapshot.observationDate}, divided by 1000. Future records and sites with zero operational buildings excluded. ${snapshot.operationalSites} operational sites across ${snapshot.sites} listed sites. Snapshot date is the newest included observation, not the download date. Regional zero means no listed operational capacity, not no real-world capacity. Dataset is incomplete and US-biased. Retrieved ${new Date().toISOString().slice(0, 10)}. Source: Epoch AI (CC BY).`;
      const label = `Epoch AI IT-power timeline · ${snapshot.observationDate}`;
      if (rows.length) {
        if (rows.length !== 1) throw new Error("Duplicate metric observations need review");
        if (Number(rows[0].value) === value) continue;
        await client.query("UPDATE story_metric_values SET value=$1, source_label=$2, source_url=$3, notes=$4 WHERE id=$5", [value, label, EPOCH_TIMELINES_URL, notes, rows[0].id]);
        updated++;
      } else {
        await client.query(
          "INSERT INTO story_metric_values (story_id,user_id,value,recorded_at,source_label,source_url,notes,is_ai_sourced,dimension,dataset_key) VALUES ($1,$2,$3,$4::date,$5,$6,$7,false,$8,$9)",
          [story.id,story.user_id,value,snapshot.observationDate,label,EPOCH_TIMELINES_URL,notes,dimension,story.dataset_key || "main"],
        );
        added++;
      }
    }
    await client.query("COMMIT");
    return { storyId: story.id, name: story.name, storyType: "data", added, updated,
      status: added || updated ? "updated" : "unchanged",
      reason: added || updated ? `Epoch snapshot ${snapshot.observationDate}: ${added} added, ${updated} revised.` : `Epoch checked successfully; snapshot ${snapshot.observationDate} is already captured and unchanged.`,
      observationDate: snapshot.observationDate };
  } catch (e) { await client.query("ROLLBACK"); throw e; }
  finally { client.release(); }
}
