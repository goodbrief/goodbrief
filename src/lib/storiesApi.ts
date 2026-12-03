import { http } from "@/lib/http";
import type { Story, StoryArticle, StorySummaryHistory, StoryMetricValue } from "@/types/stories";
import { DEFAULT_RESEARCH_CONFIG, type StoryResearchConfig } from '@/types/stories';

interface StoryRow {
  id: string;
  name: string;
  icon: string;
  description: string;
  summary: string;
  created_at: string;
  updated_at: string;
  auto_enrich_schedule?: string;
  last_enriched_at?: string;
  summary_updated_at?: string;
  archived: boolean;
  story_type: Story["storyType"];
  metric_config?: string | Story["metricConfig"];
  research_config?: Partial<StoryResearchConfig>;
  research_state?: Story["researchState"];
  config_version?: number;
}

interface MetricValueRow {
  id: string;
  story_id: string;
  user_id: string;
  dataset_key?: string;
  value: number | string;
  recorded_at: string;
  source_label?: string;
  source_url?: string;
  notes?: string;
  is_ai_sourced?: boolean;
  dimension?: string;
  created_at: string;
  eligible_for_chart?: boolean;
  observation_warning?: string;
  revision_history?: StoryMetricValue["revisionHistory"];
}

/** Fail closed during a partial rollout: an older backend otherwise silently
 * drops mode=auto and could save a default Monday/first-of-month schedule. */
async function requireAutoScheduling(schedule:unknown):Promise<void> {
  let parsed = schedule;
  if(typeof parsed==='string'){try{parsed=JSON.parse(parsed);}catch{return;}}
  if(!parsed || typeof parsed !== 'object' || !('mode' in parsed) || parsed.mode !== 'auto')return;
  let supported=false;
  try {supported=(await http.get<{ auto_spread?: boolean }>('/api/stories/scheduling-capabilities'))?.auto_spread===true;}catch{/* no write on a missing/failed capability check */}
  if(!supported)throw new Error('Auto spread is not available on the server yet. Choose exact day, or retry after the server update. Nothing was saved.');
}

function mapStory(d: StoryRow): Story {
  let metricConfig = null;
  if (d.metric_config) {
    try { metricConfig = typeof d.metric_config === "string" ? JSON.parse(d.metric_config) : d.metric_config; } catch { /* Older rows can lack a readable metric configuration. */ }
  }
  return {
    id: d.id, name: d.name, description: d.description || "",
    icon: d.icon || "📊", summary: d.summary || "",
    createdAt: d.created_at, updatedAt: d.updated_at,
    autoEnrichSchedule: d.auto_enrich_schedule || null,
    lastEnrichedAt: d.last_enriched_at || null,
    summaryUpdatedAt: d.summary_updated_at || null,
    archived: d.archived || false,
    storyType: d.story_type || "narrative",
    metricConfig,
    researchConfig: {...DEFAULT_RESEARCH_CONFIG,...d.research_config},
    researchState: d.research_state || {}, configVersion:d.config_version,
  };
}

/** Creation from the shared Edit-chat draft; nothing runs until this explicit save. */
export async function createStoryFromDraft(draft:Record<string,unknown>,messages:{role:'user'|'assistant';content:string}[]):Promise<Story> {
  await requireAutoScheduling(draft.auto_enrich_schedule);
  return mapStory(await http.post('/api/stories',{...draft,setup_messages:messages.slice(-12)}));
}

export async function fetchStories(): Promise<Story[]> {
  const data = await http.get<StoryRow[]>("/api/stories");
  return (data || []).map(mapStory);
}

export async function createStory(
  name: string,
  description: string,
  icon: string,
  autoEnrichSchedule?: string,
  storyType: "narrative" | "chat" | "data" = "narrative",
  metricConfig?: Story["metricConfig"],
  researchConfig?: Partial<StoryResearchConfig>,
): Promise<Story> {
  await requireAutoScheduling(autoEnrichSchedule);
  const data = await http.post<StoryRow>("/api/stories", {
    name, description, icon,
    auto_enrich_schedule: autoEnrichSchedule || null,
    story_type: storyType,
    metric_config: metricConfig || null,
    ...(researchConfig ? {research_config:researchConfig} : {}),
  });
  return mapStory(data);
}

export async function updateStory(id: string, updates: {
  name?: string; description?: string; icon?: string;
  auto_enrich_schedule?: string | null; summary?: string;
  metric_config?: Story["metricConfig"];
  research_config?: Partial<StoryResearchConfig>; expected_version?:number; archived?:boolean;
}): Promise<void> {
  await requireAutoScheduling(updates.auto_enrich_schedule);
  await http.patch(`/api/stories/${id}`, updates);
}

export async function deleteStory(id: string): Promise<void> {
  await http.del(`/api/stories/${id}`);
}

export async function linkArticleToStory(storyId: string, articleId: string, notes?: string): Promise<void> {
  // Upsert + stories.updated_at bump happen server-side in one transaction.
  await http.put(`/api/stories/${storyId}/articles/${articleId}`, { notes: notes || "" });
}

export async function unlinkArticleFromStory(storyId: string, articleId: string): Promise<void> {
  await http.del(`/api/stories/${storyId}/articles/${articleId}`);
}

export async function fetchSummaryHistory(storyId: string): Promise<StorySummaryHistory[]> {
  // Server defaults to the same limit of 20, newest first.
  const data = await http.get<{ id: string; story_id: string; summary: string; change_description?: string; created_at: string }[]>(`/api/stories/${storyId}/summary-history`);
  return (data || []).map((r) => ({
    id: r.id, storyId: r.story_id, summary: r.summary,
    changeDescription: r.change_description || null, createdAt: r.created_at,
  }));
}

// ── Metric Values API ──

export async function fetchMetricValues(storyId: string, datasetKey = "main"): Promise<StoryMetricValue[]> {
  const data = await http.get<MetricValueRow[]>(`/api/stories/${storyId}/metrics`, { query: { dataset_key: datasetKey } });
  return (data || []).map((r) => ({
    id: r.id, storyId: r.story_id, userId: r.user_id, datasetKey: r.dataset_key || "main",
    eligibleForChart:r.eligible_for_chart!==false,observationWarning:r.observation_warning||null,
    revisionHistory:r.revision_history||[],
    value: Number(r.value), recordedAt: r.recorded_at,
    sourceLabel: r.source_label || null, sourceUrl: r.source_url || null,
    notes: r.notes || null, isAiSourced: r.is_ai_sourced || false,
    dimension: r.dimension || null,
    createdAt: r.created_at,
  }));
}

export async function addMetricValue(
  storyId: string,
  value: number,
  recordedAt: string,
  sourceLabel?: string,
  sourceUrl?: string,
  notes?: string,
  isAiSourced = false,
  dimension?: string,
  datasetKey = "main",
  observationStatus: 'final'|'preliminary'|'unknown'='unknown',
  correction?: {replace_existing_id:string;expected_revision:number},
): Promise<StoryMetricValue> {
  const r = await http.post<MetricValueRow>(`/api/stories/${storyId}/metrics`, {
    value,
    recorded_at: recordedAt,
    source_label: sourceLabel || null,
    source_url: sourceUrl || null,
    notes: notes || null,
    is_ai_sourced: isAiSourced,
    dimension: dimension || null,
    dataset_key: datasetKey,
    observation_status:observationStatus,
    ...correction,
  });
  return {
    id: r.id, storyId: r.story_id, userId: r.user_id,
    value: Number(r.value), recordedAt: r.recorded_at,
    sourceLabel: r.source_label || null, sourceUrl: r.source_url || null,
    notes: r.notes || null, isAiSourced: r.is_ai_sourced || false,
    dimension: r.dimension || null,
    createdAt: r.created_at,
  };
}

export async function deleteMetricValue(storyId: string, valueId: string): Promise<void> {
  await http.del(`/api/stories/${storyId}/metrics/${valueId}`);
}
