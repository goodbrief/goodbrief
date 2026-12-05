import { feedTitleSql } from "./mcpFeedProjection.js";
import { latestIssueChild, recordArticleGuard, listingParents } from "../adapterEngine/persistence.js";
import { adapterLibrary } from "../adapters/registry.js";
import type { McpScope } from "./mcpAuth.js";

/** Fixed read projections, NOT a table/SQL proxy. Every child and each parent
 * must belong to the token owner, even if malformed cross-tenant links exist.
 * Never add profiles.*, config.*, provider errors, headers or storage tokens. */
export type LibraryResource = {
  kind: string; description: string; scopes: McpScope[]; from: string;
  fields: string; title: string; date?: string; id?: string; guard?: string;
  parents?: Partial<Record<"article_id" | "story_id" | "feed_id" | "entry_id", string>>;
  searchable?: boolean; numericId?: boolean;
};
const articleParent = "JOIN articles a ON a.id=r.article_id AND a.user_id=$1 JOIN feeds f ON f.id=a.feed_id AND f.user_id=$1";
const storyParent = "JOIN stories s ON s.id=r.story_id AND s.user_id=$1";
const feedParent = "JOIN feeds f ON f.id=r.feed_id AND f.user_id=$1";
const optionalArticle = "AND (r.article_id IS NULL OR EXISTS (SELECT 1 FROM articles a WHERE a.id=r.article_id AND a.user_id=$1 AND a.feed_id=r.feed_id))";
const entryParent = "JOIN dataset_entries e ON e.id=r.entry_id AND e.user_id::text=$1 JOIN stories s ON s.id=e.dataset_id AND s.user_id=$1";

const adapterRecord: LibraryResource = {
  kind: "adapter_record", description: "Structured observations from your bound feeds, searchable by title and description.",
  scopes: ["articles:read"], from: listingParents, guard: recordArticleGuard, date: "r.observed_at",
  fields: "r.feed_id,r.article_id,r.fields,r.observed_at", title: `COALESCE(r.fields->>'title',${feedTitleSql})`,
  parents: {feed_id: "r.feed_id", article_id: "r.article_id"},
};

export const libraryResources: readonly LibraryResource[] = [
  { kind:"article_attachment",description:"Private article files and extracted searchable text. Binary files and storage paths are excluded; search text through the parent article",scopes:["articles:read"],
    from:`article_attachments r ${articleParent}`,searchable:false,
    fields:"r.article_id,r.file_name,r.mime_type,r.size_bytes,r.indexing_status,r.extracted_text,r.text_layout_version,r.ocr_status,r.ocr_state->>'model' AS ocr_model,r.created_at",title:"r.file_name",parents:{article_id:"r.article_id",feed_id:"a.feed_id"} },
  { kind:"article_note", description:"User-authored article notes (not AI chat)", scopes:["articles:read"],
    from:`article_comments r ${articleParent}`, fields:"r.article_id,r.content,r.created_at,r.updated_at", title:"a.title",
    guard:"left(r.content,11)<>'__ai_chat__'", parents:{article_id:"r.article_id",feed_id:"a.feed_id"} },
  { kind:"story_chat", description:"Saved story conversation; assistant text is not verified fact", scopes:["stories:read"],
    from:`story_chat_messages r ${storyParent}`, fields:"r.story_id,r.role,r.content,r.created_at", title:"s.name", parents:{story_id:"r.story_id"} },
  { kind:"story_run",description:"Full retained research report, evidence, coverage and safe run status, including quiet checks",scopes:["stories:read"],
    from:`story_runs r ${storyParent}`,fields:"r.story_id,r.status,r.trigger,r.attempt,r.result,r.article_id,r.error_code,r.retry_at,r.created_at,r.finished_at",title:"s.name",parents:{story_id:"r.story_id"} },
  { kind:"story_configuration",description:"Versioned monitoring instructions, source policy, schedules and chart configuration",scopes:["stories:read"],
    from:`story_config_history r ${storyParent}`,fields:"r.story_id,r.version,r.configuration,r.created_at",title:"s.name",parents:{story_id:"r.story_id"} },
  { kind:"story_revision", description:"Retained past story summaries and change descriptions", scopes:["stories:read"],
    from:`story_summary_history r ${storyParent}`, fields:"r.story_id,r.summary,r.change_description,r.created_at", title:"s.name", parents:{story_id:"r.story_id"} },
  { kind:"story_metric", description:"Metric observations, dimensions, dataset keys and source evidence", scopes:["stories:read"],
    from:`story_metric_values r ${storyParent}`, fields:"r.story_id,r.dataset_key,r.value,r.recorded_at,r.source_label,r.source_url,r.notes,r.is_ai_sourced,r.dimension,r.created_at,r.observation_status,r.revision_history",
    title:"s.name",date:"r.recorded_at", parents:{story_id:"r.story_id"} },
  { kind:"source_snapshot", description:"Retained crawler and prediction-market data with schema at collection time", scopes:["articles:read"],
    from:`crawler_data_points r ${feedParent}`, fields:"r.feed_id,r.extracted_at,r.data,r.schema_snapshot,r.created_at", title:feedTitleSql, date:"r.extracted_at", parents:{feed_id:"r.feed_id"} },
  { kind:"publication_issue", description:"PDF issue metadata and complete structured analysis (sections, tables and chart interpretations), not PDF binary", scopes:["articles:read"],
    from:`publication_issues r ${articleParent}`, id:"r.article_id", guard:"r.feed_id=a.feed_id",
    fields:"r.article_id,r.feed_id,r.source_url,r.file_name,r.mime_type,r.size_bytes,r.page_count,r.issue_number,r.cover_image_url,r.status,r.summary_json,r.processed_at,r.created_at,r.updated_at",
    title:"a.title", parents:{article_id:"r.article_id",feed_id:"r.feed_id"} },
  adapterRecord,
  ...adapterLibrary.map(entry => entry.resource),
  { kind:"newsletter", description:"Retained newsletter/email archive bodies, including emails without an article; excludes transport headers and provider errors", scopes:["articles:read"],
    from:`newsletter_raw_emails r ${feedParent}`,guard:`true ${optionalArticle}`,
    fields:"r.feed_id,r.article_id,r.subject,r.text_body,r.html_body,r.email_date,r.status,r.listing_count,r.created_at",title:"r.subject",
    date:"COALESCE(r.email_date,r.created_at)",parents:{article_id:"r.article_id",feed_id:"r.feed_id"} },
  { kind:"transcript", description:"Complete stored transcript, words, timestamps, turns and speaker evidence, including partial processing results. Search text is already indexed through article search", scopes:["articles:read","transcripts:read"],
    from:`podcast_transcripts r ${articleParent}`,id:"r.article_id",guard:"r.feed_id=a.feed_id",searchable:false,
    fields:"r.article_id,r.feed_id,r.status,r.stt_provider,r.stt_model,r.language,r.duration_seconds,r.transcript_text,r.words,r.turns,r.speaker_map,r.completed_at,r.created_at,r.updated_at",
    title:"a.title",parents:{article_id:"r.article_id",feed_id:"r.feed_id"} },
  { kind:"story_entry", description:"Retained structured story/dataset entries and notes", scopes:["stories:read"],
    from:"dataset_entries r JOIN stories s ON s.id=r.dataset_id AND s.user_id=$1",
    fields:"r.dataset_id AS story_id,r.name,r.notes,r.created_at,r.updated_at",title:"r.name",parents:{story_id:"r.dataset_id"} },
  { kind:"story_field", description:"Structured story field definitions", scopes:["stories:read"],
    from:"dataset_fields r JOIN stories s ON s.id=r.dataset_id AND s.user_id=$1",
    fields:"r.dataset_id AS story_id,r.name,r.field_type,r.options,r.sort_order,r.created_at",title:"r.name",parents:{story_id:"r.dataset_id"} },
  { kind:"entry_value", description:"Structured entry field values; field and entry must belong to the same owned story", scopes:["stories:read"],
    from:`entry_values r ${entryParent} JOIN dataset_fields d ON d.id=r.field_id AND d.user_id::text=$1 AND d.dataset_id=e.dataset_id`,
    fields:"r.entry_id,r.field_id,r.value,e.dataset_id AS story_id,d.name AS field_name",title:"e.name",date:"e.updated_at",parents:{entry_id:"r.entry_id",story_id:"e.dataset_id"} },
  { kind:"entry_article", description:"Article links on structured entries; requires both story and article access", scopes:["stories:read","articles:read"],
    searchable:false,
    from:`entry_articles r ${entryParent} ${articleParent}`,
    fields:"r.entry_id,r.article_id,r.created_at,e.dataset_id AS story_id",title:"a.title",parents:{entry_id:"r.entry_id",story_id:"e.dataset_id",article_id:"r.article_id",feed_id:"a.feed_id"} },
  { kind:"story_automation", description:"Story automation schedule/state; arbitrary legacy config is deliberately excluded", scopes:["stories:read"],
    from:`dataset_automations r ${storyParent}`,fields:"r.story_id,r.name,r.automation_type,r.schedule,r.enabled,r.last_run_at,r.created_at",title:"r.name",parents:{story_id:"r.story_id"} },
  { kind:"cluster", description:"Currently retained smart-sorting clusters; replaced clusters are not archived", scopes:["articles:read"],
    from:"story_clusters r",fields:"r.title,r.importance,r.category,r.computed_at",title:"r.title",date:"r.computed_at" },
  { kind:"prompt_revision", description:"Own saved prompt revisions only, available with explicit settings:read consent", scopes:["settings:read"],
    from:"prompt_history r",fields:"r.prompt_key,r.old_value,r.new_value,r.changed_at",title:"r.prompt_key",date:"r.changed_at",
    guard:"(r.prompt_key LIKE 'custom_prompts.%' OR r.prompt_key ~ '^recaps\\.[^.]+\\.customPrompt$' OR r.prompt_key IN ('youtube_episode_recap.customPrompt','podcast_episode_recap.customPrompt'))" },
  { kind:"usage", description:"Own AI usage records and audio seconds; no key values, fingerprints or other users' totals", scopes:["settings:read"],
    from:"llm_usage r",fields:"r.feature,r.model,r.provider,r.prompt_tokens,r.completion_tokens,r.total_tokens,r.audio_seconds,r.created_at",
    title:"r.feature",numericId:true,searchable:false },
];

export const libraryKinds = libraryResources.map(r => r.kind);
export const searchableLibraryKinds = libraryResources.filter(r => r.searchable !== false).map(r => r.kind);
export function libraryResource(kind: string) { return libraryResources.find(r => r.kind === kind); }
export function canReadResource(resource: LibraryResource, scopes: Set<string>) { return resource.scopes.every(s => scopes.has(s)); }
export function requireResourceScope(resource: LibraryResource, scopes: Set<string>) {
  for (const s of resource.scopes) if (!scopes.has(s)) throw new Error(`Missing OAuth scope: ${s}`);
}

// IDs are text across the UNION because usage IDs are bigint, others UUID.
// All JSON is built from explicit data columns, never a complete database row.
export function libraryResourceSql(resource: LibraryResource): string {
  const parents = ["article_id","story_id","feed_id","entry_id"].map(k =>
    `${resource.parents?.[k] || "NULL::uuid"} AS ${k}`).join(",");
  return `SELECT (${resource.id || "r.id"})::text AS id,COALESCE(${resource.title},'${resource.kind}') AS title,
    ${resource.date || "r.created_at"} AS occurred_at,${parents},to_jsonb(payload) AS payload
    FROM ${resource.from} CROSS JOIN LATERAL (SELECT ${resource.fields}) payload
    WHERE r.user_id::text=$1 ${resource.guard ? `AND (${resource.guard})` : ""}`;
}

/** Immutable expressions match the GIN indexes in 20260921143000 exactly.
 * Search content, not transport JSON keys/IDs. Newsletter HTML is stripped and
 * only used when no plain body exists. Parent titles remain in parent search. */
const searchColumns:Record<string,string[]>={
  adapter_record:["r.fields->>'title'","r.fields->>'description'"],
  article_note:["r.content"],story_chat:["r.content"],story_revision:["r.summary","r.change_description"],
  story_run:["r.result::text"],story_configuration:["r.configuration::text"],
  story_metric:["r.source_label","r.notes","r.dimension","r.value::text"],
  source_snapshot:["r.data::text"],publication_issue:["r.file_name","r.issue_number","r.summary_json::text"],
  ...Object.fromEntries(adapterLibrary.map(entry => [entry.resource.kind, entry.searchColumns])),
  newsletter:["r.subject","COALESCE(NULLIF(r.text_body,''),regexp_replace(COALESCE(r.html_body,''),'<[^>]+>',' ','g'))"],
  story_entry:["r.name","r.notes"],story_field:["r.name","r.options::text"],entry_value:["r.value::text"],
  story_automation:["r.name","r.automation_type"],cluster:["r.title","r.category"],
  prompt_revision:["r.prompt_key","r.old_value","r.new_value"],
};
export function librarySearchExpression(resource:LibraryResource) {
  return searchColumns[resource.kind].map(c=>`COALESCE(${c},'')`).join(" || ' ' || ");
}
function librarySearchWhere(resource:LibraryResource, scope: "global" | "collection") {
  const inclusion = resource.kind === "adapter_record"
    ? `AND ${latestIssueChild} ${scope === "global" ? "AND b.include_in_search" : ""}` : "";
  return `r.user_id::text=$1 ${inclusion} ${resource.guard?`AND (${resource.guard})`:""}`;
}
export function librarySearchSql(resource: LibraryResource, nativeDates = false, scope: "global" | "collection" = "global"): string {
  const parents=["article_id","story_id","feed_id","entry_id"].map(k=>`'${k}',${resource.parents?.[k]||"NULL::uuid"}`).join(",");
  const date=resource.date||"r.created_at";
  const select = `SELECT '${resource.kind}'::text AS type,(${resource.id||"r.id"})::text AS id,COALESCE(${resource.title},'${resource.kind}') AS title,
    jsonb_build_object(${parents},'match_kind','${resource.kind}','occurred_at',${date}) AS data,
    0::float8 AS rank,COALESCE(EXTRACT(EPOCH FROM ${date}),0) AS date
    ${nativeDates ? `,${date} AS sort_date,${resource.id||"r.id"} AS native_id` : ""}
    FROM ${resource.from} WHERE ${librarySearchWhere(resource,scope)}`;
  const expression = librarySearchExpression(resource);
  const matches = (fields: string) => `to_tsvector('simple'::regconfig,${fields}) @@ websearch_to_tsquery('simple',$2)`;
  if (resource.kind !== "adapter_record") return `${select} AND ${matches(expression)}`;
  // Keep the physical-record GIN expression usable for unchanged heads. The other
  // branch starts with the sparse links whose copied observation wins.
  return `${select} AND (copy.observed_at IS NULL OR copy.observed_at<=physical.observed_at)
      AND ${matches(expression.replaceAll("r.fields", "physical.fields"))}
    UNION ALL ${select} AND copy.observed_at>physical.observed_at AND ${matches(expression)}`;
}
export function libraryEvidenceSql(resource:LibraryResource) {
  return `SELECT (${resource.id||"r.id"})::text AS id,ts_headline('simple',${librarySearchExpression(resource)},
      websearch_to_tsquery('simple',$2),'StartSel=<mark>, StopSel=</mark>, MaxFragments=2, MaxWords=30, MinWords=12') AS headline
    FROM ${resource.from} WHERE ${librarySearchWhere(resource,"global")} AND ${resource.id||"r.id"}=ANY($3::uuid[])`;
}
