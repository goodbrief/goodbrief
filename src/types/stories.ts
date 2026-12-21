export interface MetricConfig {
  observationPolicy?: 'reported'|'final_only';
  title?: string;
  datasets?: MetricDataset[];
  unit: string;
  definition: string;
  geography: string;
  preferredSources: string;
  frequency: "monthly" | "quarterly" | "annually" | "weekly" | "as_available";
  valueType: "absolute" | "percentage" | "index" | "ratio";
  directionGoal: "up" | "down" | "neutral";
  dimensions?: string[];
  dataSource?: "grounded_search" | "epoch_ai_it_power" | "manual";
  lastSync?: { status: string; reason?: string; checkedAt: string; added?: number; updated?: number };
  automaticSync?: { status: string; checkedAt: string; attempt: number; nextRetryAt?: string };
}

export interface MetricDataset extends Omit<MetricConfig, "datasets"> { key: string; title: string; }

export interface Story {
  researchConfig?: StoryResearchConfig;
  researchState?: { understanding?: string; as_of?: string };
  configVersion?: number;
  id: string;
  name: string;
  description: string;
  icon: string;
  summary: string;
  createdAt: string;
  updatedAt: string;
  autoEnrichSchedule: string | null;
  lastEnrichedAt: string | null;
  summaryUpdatedAt: string | null;
  archived: boolean;
  storyType: "narrative" | "chat" | "data";
  metricConfig: MetricConfig | null;
}

export interface StoryResearchConfig {
  sources: 'library'|'web'|'both'; publication: 'material'|'always';
  publish_updates: boolean; show_in_all: boolean; include_in_recaps: boolean;
  instructions: string; criteria: string; preferred_sources: string;
  model: string; search_model: string; max_searches: number;
  expires_at: string|null; feed_ids: string[]; tag_ids: string[]; milestones: string[];
}
export const DEFAULT_RESEARCH_CONFIG: StoryResearchConfig = {
  sources:'library',publication:'material',publish_updates:true,show_in_all:true,include_in_recaps:true,
  instructions:'',criteria:'',preferred_sources:'',model:'',search_model:'',max_searches:2,
  expires_at:null,feed_ids:[],tag_ids:[],milestones:[],
};

export interface StorySummaryHistory {
  id: string;
  storyId: string;
  summary: string;
  changeDescription: string | null;
  createdAt: string;
}

export interface StoryRun {
  id: string;
  story_id: string;
  status: string;
  story_name: string;
  created_at: string;
  article_id?: string;
  error_code?: string;
  retry_at?: string;
  result: {
    title?: string;
    reason?: string;
    stage?: string;
    calls?: number;
    searches?: number;
    coverage?: { research_partial?: boolean; library_candidates?: number; research_time_limited?: boolean; charts_incomplete?: boolean };
    diagnostics?: { provider?: string; model?: string; keyId?: string; httpStatus?: number; transportCode?: string };
    trackers?: { datasets?: { datasetKey: string; name: string; status: string; reason: string }[] };
  };
}

export interface StoryRunsPage { runs: StoryRun[]; next_before?: string }

export interface EnrichmentResponse {
  results?: { status: string; reason?: string; added?: number; updated?: number; run_id?: string }[];
}

export interface StoryArticle {
  id: string;
  storyId: string;
  articleId: string;
  notes: string;
  createdAt: string;
}

export interface StoryMetricValue {
  revisionHistory?: {value:string|number;source_label:string|null;source_url:string|null;notes:string|null;observation_status:string;corrected_at:string}[];
  eligibleForChart?: boolean;
  observationWarning?: string|null;
  datasetKey?: string;
  id: string;
  storyId: string;
  userId: string;
  value: number;
  recordedAt: string;
  sourceLabel: string | null;
  sourceUrl: string | null;
  notes: string | null;
  isAiSourced: boolean;
  dimension: string | null;
  createdAt: string;
}
