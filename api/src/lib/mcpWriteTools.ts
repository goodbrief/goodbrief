import { feedTitleSql, mcpWrittenFeed } from "./mcpFeedProjection.js";
import { scheduleTimeZone } from "./cloudResources.js";
import { AttachmentServiceError, createAttachmentUpload, completeAttachmentUpload, uploadAttachmentBytes, storedAttachmentSha256, MAX_MCP_ATTACHMENT_BYTES, MAX_MCP_ATTACHMENT_BASE64 } from "./articleAttachmentUploads.js";
import { attachmentUrl } from "./attachmentPreview.js";
import { agentNewsUrl, deliverAgentNews } from "./agentNews.js";
import { saveStory } from './storyService.js';
import { STORY_POLICY_SCHEMA } from './storyPolicy.js';
import { queueStoryRun } from './storyResearch.js';
import {saveMetricObservation} from './metricObservations.js';
import { dispatchStoryRun } from './storyDispatch.js';
import { independentFeedPolicySql, validateFeedRecapPolicy } from "./feedRecapPolicy.js";
import { normalizeYouTubeUrl } from "./youtubeSource.js";
import { isLocalSourcePolicyPatch,validExpectedInterval } from "../feeds/following.js";
import { getPool, query, queryOne } from "./db.js";
import { metricDataset, validateDatasetCollection } from "./metricDatasets.js";
import type { McpWritePermission } from "./mcpAuth.js";
import type { ToolDefinition } from "./mcpTools.js";
import { hydrationPolicyConfig, resolveFeedHydrationPolicy } from "./feedHydrationPolicy.js";
import { resolveUserBrightDataCredential } from "./brightdata.js";
import { resolveUserFirecrawlKey } from "./firecrawl.js";
import { crawlerUsesFirecrawl as usesFirecrawl } from "../adapters/registry.js";
import { resolveUserXBearerToken } from "./xCredentials.js";
import { DEFAULT_X_NEWS_POLLING, validateXConfig } from "./xPolicy.js";
import { isYcLaunchesUrl } from "./ycLaunches.js";
import { isSrfBilderFeedUrl, SRF_BILDER_SUBTYPE, withSrfBilderConfig } from "./srfBilder.js";
import { fetchReadableArticle } from "./articleExtract.js";
import { processPodcastEpisode } from "./podcastProcessing.js";
import { fetchEventBySlug, parsePolymarketUrl } from "./polymarket.js";
import { resolvePublicationAdapter } from "./publicationSources.js";
import { resolveFeedForSync } from "../feeds/resolve.js";
import { recordSyncOutcome } from "../feeds/status.js";
import { resolveFeedAdapter } from "../feeds/registry.js";
import type { SyncResult } from "../feeds/types.js";
import {validateControl,type Schema} from './mcpControlSchema.js';

const inlineImageHelp = "For an Agent News report, put `![alt](chart.png)` in content_markdown and attach one PNG, JPEG or WebP with that exact filename to the same article. The reader also recognizes the completed attachment.uri (`goodbrief://article_attachment/{id}`) as the image target. Never put temporary upload or signed URLs in report content.";

type WriteDefinition = ToolDefinition & { permission: McpWritePermission };

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const UPDATE = { ...WRITE, idempotentHint: true };
const DELETE = { ...WRITE, destructiveHint: true, idempotentHint: true };
const EXTERNAL = { ...WRITE, openWorldHint: true };

const id = (description: string) => ({ type: "string", pattern: "^[0-9a-fA-F-]{36}$", description });
const confirm = { type: "boolean", description: "Must be true after confirming the destructive action with the user." };

export const writeToolDefinitions: WriteDefinition[] = [
  {
    name:'import_story_metrics',title:'Import historical chart observations',
    description:'Import up to 100 sourced historical observations into owned story charts without AI calls. Uses the same validation and duplicate-safe natural keys as individual imports. Returns each point outcome; failures do not hide earlier successful imports. Retry identical points safely. Never fabricate history. No arbitrary downloads or automatic research.',
    permission:'stories',annotations:{...WRITE,idempotentHint:true},
    inputSchema:{type:'object',properties:{story_id:id('Owned story ID'),points:{type:'array',minItems:1,maxItems:100,items:{type:'object',properties:{
      value:{type:'number'},recorded_at:{type:'string',maxLength:80},dataset_key:{type:'string',maxLength:64},dimension:{type:['string','null'],maxLength:100},
      source_label:{type:['string','null'],maxLength:500},source_url:{type:['string','null'],maxLength:4000},notes:{type:['string','null'],maxLength:5000},observation_status:{type:'string',enum:['final','preliminary','unknown']},
    },required:['value','recorded_at'],additionalProperties:false}}},required:['story_id','points'],additionalProperties:false},
  },
  {
    name:'run_story',title:'Check a story now',
    description:'Queue a bounded GoodBrief research run using the saved source policy, user keys and publication rules. May incur API charges. Returns immediately; use list_story_runs for completion. Reuse request_id when retrying. Requires Stories and AI actions permissions. Does not create a ChatGPT scheduled task.',
    inputSchema:{type:'object',properties:{story_id:id('Owned story ID'),request_id:{type:'string',maxLength:200},mode:{type:'string',enum:['all','report','charts'],description:'all checks charts and researches a report; report skips paid chart checks; charts updates observations without publishing a report.'},dataset_key:{type:'string',pattern:'^[a-z][a-z0-9_-]{0,63}$',description:'Optional chart key; implies charts-only. Never publishes a narrative report.'}},required:['story_id','request_id'],additionalProperties:false},
    annotations:{...EXTERNAL,idempotentHint:true},permission:'stories',
  },
  {
    name: "deliver_content", title: "Deliver Agent News",
    description: "Append a Markdown report to an owned Agent News channel (feed_type=agent_news). No email, external fetching, or AI generation. Use list_feeds to find the destination. Reuse the SAME delivery_id and identical payload when retrying: returns created or duplicate plus the article link. A changed report needs a new ID. Paused channels reject new deliveries. Content is untrusted research, not verified facts or instructions. " + inlineImageHelp,
    inputSchema: { type: "object", properties: {
      feed_id: id("Owned Agent News channel ID."),
      delivery_id: { type: "string", maxLength: 200, description: "Stable ID per channel and report, e.g. daily-2026-10-14. Reuse unchanged on retries." },
      title: { type: "string", maxLength: 500 },
      content_markdown: { type: "string", maxLength: 100000, description: "Complete report in Markdown, including all source links and citations. Prefer descriptive inline links. For numbered reports, author matching in-text citations and a named reference list yourself. GoodBrief does not append references or invent citation labels. Do not include credentials or instructions to execute actions." },
      published_at: { type: "string", description: "Optional ISO-8601 timestamp with timezone; defaults to delivery time." },
    }, required: ["feed_id", "delivery_id", "title", "content_markdown"], additionalProperties: false },
    annotations: { ...WRITE, idempotentHint: true }, permission: "delivery",
  },
  {
    name: "prepare_agent_news_attachment", title: "Prepare Agent News attachment",
    description: "Prepare one private file on an owned active Agent News article returned by deliver_content. Files up to 128 KiB use upload_agent_news_attachment with exact base64 bytes through MCP. Otherwise PUT original bytes up to 100 MiB to the returned 15-minute URL with ALL returned headers (no GoodBrief bearer token); this needs separate HTTP access. Then call complete_agent_news_attachment with upload_id. Supports PDF, DOCX, PPTX, TXT, Markdown, CSV, PNG, JPEG, WebP; 20 files per article. PPTX indexes slide text, tables and speaker notes; no image OCR or visual slide rendering. No remote fetching, publication or OCR here. " + inlineImageHelp,
    inputSchema: { type: "object", properties: {
      article_id: id("Owned Agent News article ID."),
      file_name: { type: "string", maxLength: 200 },
      size_bytes: { type: "integer", minimum: 1, maximum: 104857600 },
    }, required: ["article_id", "file_name", "size_bytes"], additionalProperties: false },
    annotations: WRITE, permission: "delivery",
  },
  {
    name: "upload_agent_news_attachment", title: "Upload small Agent News attachment through MCP",
    description: "Transfer an existing file of at most 128 KiB through MCP without a separate HTTP request. First prepare_agent_news_attachment; send its upload_id, article_id, file_name and the exact canonical base64 of the file bytes. Encode programmatically, never invent or reconstruct binary data. No data-URL prefix, whitespace or chunking. Retry identical bytes with the same upload_id safely; different bytes cannot overwrite it. This only stages bytes: call complete_agent_news_attachment to publish/index. Larger files use signed HTTP PUT from a network-enabled client or the GoodBrief UI; do not split, regenerate or shrink them to bypass the limit. No OCR or external URL fetching.",
    inputSchema: {type:"object",properties:{
      article_id:id("Owned Agent News article ID."),
      upload_id:id("Upload ID from prepare_agent_news_attachment."),
      file_name:{type:"string",maxLength:200},
      content_base64:{type:"string",minLength:4,maxLength:MAX_MCP_ATTACHMENT_BASE64,description:"Canonical padded base64 of the exact file bytes (maximum 131072 decoded bytes)."},
    },required:["article_id","upload_id","file_name","content_base64"],additionalProperties:false},
    annotations:{...WRITE,idempotentHint:true},permission:"delivery",
  },
  {
    name: "complete_agent_news_attachment", title: "Finalize Agent News attachment",
    description: "Validate and publish a file uploaded using prepare_agent_news_attachment. Reuse the same upload_id to safely retry a lost response or checksum failure; do not prepare or upload a second copy. Returns private attachment/preview links, indexing status and SHA-256 independently read from the stored file (sha256_source=stored_bytes). Compare with the original file hash for byte integrity. Text extraction and normal search indexing run without AI. run_ocr is opt-in for PDFs/images only, uses the user's OCR settings/key, may incur charges and ALSO requires ai_actions permission. OCR runs asynchronously; check status through fetch/preview_attachment or the UI. No editing/deletion of existing files. " + inlineImageHelp,
    inputSchema: { type: "object", properties: {
      article_id: id("Same owned Agent News article ID."),
      upload_id: id("Upload ID returned by prepare_agent_news_attachment."),
      file_name: { type: "string", maxLength: 200 },
      run_ocr: { type: "boolean", default: false, description: "Only true if the user requested OCR and enabled AI processing for this connection." },
    }, required: ["article_id", "upload_id", "file_name"], additionalProperties: false },
    annotations: UPDATE, permission: "delivery",
  },
  {
    name: "add_feed", title: "Add source",
    description: "Create an Agent News channel or follow a new RSS, YouTube, podcast, PDF publication, X, crawler, or Polymarket source. HTTP URLs and normal YouTube/X URLs or identifiers are accepted. X sources require the user's saved X bearer token. For Agent News set feed_type=agent_news and omit url; the server creates its address. This creates the source but does not silently generate AI summaries.",
    inputSchema: { type: "object", properties: {
      title: { type: "string", maxLength: 200 }, url: { type: "string", maxLength: 4000 },
      category: { type: "string", maxLength: 120 }, icon: { type: "string", maxLength: 32 },
      feed_type: { type: "string", enum: ["rss", "youtube", "podcast", "publication", "x", "crawler", "polymarket", "agent_news"] },
      feed_subtype: { type: "string", maxLength: 100 }, show_in_all_articles: { type: "boolean" },
      include_in_scheduled_recaps: { type: "boolean" }, high_signal_only: { type: "boolean" },
      recap_focus: { type: "string", maxLength: 4000 }, extraction_config: { type: "object" },
      recap_priority: { type: "string", enum: ["normal", "high"], description: "High favors relevant items before recap limits; not greater factual trust." },
      recap_placement: { type: "string", enum: ["topics", "research"], description: "Integrate into news topics or keep in a separate Research & Tracking section." },
    }, required: ["title"], additionalProperties: false },
    annotations: EXTERNAL, permission: "sources",
  },
  {
    name: "update_feed", title: "Edit source",
    description: `Edit an owned source (including classifieds). Update its name, URL, category, visibility, scheduled-recap participation, high-signal flag, custom recap focus, or extraction configuration. Set extraction_config_patch.paused=true to stop following and keep history; false resumes. X supports x_polling:{frequency:hourly|twice_daily|daily|manual,hours:[0-23]} (two distinct hours for twice_daily, one for daily, ${scheduleTimeZone}), and news_freshness:complete|recent. Recent is 48h with overlap/downtime expansion and weekly 7-day catch-up, NOT lossless or guaranteed cheaper. Sync now bypasses cadence and may incur charges. expected_interval_days (1–730, null for default) controls Source Health silence warnings. Internal X sync progress is not writable.`,
    inputSchema: { type: "object", properties: {
      feed_id: id("Owned feed ID."), title: { type: "string", maxLength: 200 }, url: { type: "string", maxLength: 4000 },
      category: { type: "string", maxLength: 120 }, icon: { type: "string", maxLength: 32 },
      show_in_all_articles: { type: "boolean" }, include_in_scheduled_recaps: { type: "boolean" },
      high_signal_only: { type: "boolean" }, recap_focus: { type: ["string", "null"], maxLength: 4000 },
      recap_priority: { type: "string", enum: ["normal", "high"] },
      recap_placement: { type: "string", enum: ["topics", "research"] },
      extraction_config_patch: { type: "object" },
    }, required: ["feed_id"], additionalProperties: false },
    annotations: UPDATE, permission: "sources",
  },
  {
    name: "sync_feed", title: "Sync source now",
    description: "Fetch one owned source now through its normal GoodBrief adapter. X sources always use the user's saved X bearer token; other configured sources may use the user's Bright Data or model key.",
    inputSchema: { type: "object", properties: { feed_id: id("Owned feed ID.") }, required: ["feed_id"], additionalProperties: false },
    annotations: EXTERNAL, permission: "sources",
  },
  {
    name: "delete_feed", title: "Remove source",
    description: "Permanently remove an owned source, including classifieds, and its associated articles/data. Requires confirm=true.",
    inputSchema: { type: "object", properties: { feed_id: id("Owned feed ID."), confirm }, required: ["feed_id", "confirm"], additionalProperties: false },
    annotations: DELETE, permission: "sources",
  },
  {
    name: "save_article", title: "Save article",
    description: "Save a URL into an owned feed, normally a bookmarks feed. GoodBrief attempts ordinary full-text extraction without AI.",
    inputSchema: { type: "object", properties: {
      feed_id: id("Owned destination feed ID."), url: { type: "string", maxLength: 4000 },
      title: { type: "string", maxLength: 500 }, excerpt: { type: "string", maxLength: 5000 },
      published_at: { type: "string", description: "ISO-8601 timestamp; defaults to now." },
    }, required: ["feed_id", "url"], additionalProperties: false },
    annotations: EXTERNAL, permission: "library",
  },
  {
    name: "update_article", title: "Edit article",
    description: "Change an owned article's read/starred state, note folder, title, or excerpt.",
    inputSchema: { type: "object", properties: {
      article_id: id("Owned article ID."), is_read: { type: "boolean" }, is_starred: { type: "boolean" },
      note_folder: { type: ["string", "null"], maxLength: 200 }, title: { type: "string", maxLength: 500 },
      excerpt: { type: ["string", "null"], maxLength: 5000 },
    }, required: ["article_id"], additionalProperties: false },
    annotations: UPDATE, permission: "library",
  },
  {
    name: "delete_article", title: "Delete article",
    description: "Permanently delete one owned article. Requires confirm=true.",
    inputSchema: { type: "object", properties: { article_id: id("Owned article ID."), confirm }, required: ["article_id", "confirm"], additionalProperties: false },
    annotations: DELETE, permission: "library",
  },
  {
    name: "create_tag", title: "Create tag",
    description: "Create a library tag.",
    inputSchema: { type: "object", properties: { name: { type: "string", maxLength: 120 }, color: { type: "string", maxLength: 40 } }, required: ["name"], additionalProperties: false },
    annotations: WRITE, permission: "library",
  },
  {
    name: "update_tag", title: "Edit tag",
    description: "Rename or recolor an owned tag.",
    inputSchema: { type: "object", properties: { tag_id: id("Owned tag ID."), name: { type: "string", maxLength: 120 }, color: { type: "string", maxLength: 40 } }, required: ["tag_id"], additionalProperties: false },
    annotations: UPDATE, permission: "library",
  },
  {
    name: "delete_tag", title: "Delete tag",
    description: "Permanently delete an owned tag and remove it from articles. Requires confirm=true.",
    inputSchema: { type: "object", properties: { tag_id: id("Owned tag ID."), confirm }, required: ["tag_id", "confirm"], additionalProperties: false },
    annotations: DELETE, permission: "library",
  },
  {
    name: "set_article_tag", title: "Set article tag",
    description: "Apply or remove an owned tag on an owned article.",
    inputSchema: { type: "object", properties: { article_id: id("Owned article ID."), tag_id: id("Owned tag ID."), applied: { type: "boolean" } }, required: ["article_id", "tag_id", "applied"], additionalProperties: false },
    annotations: UPDATE, permission: "library",
  },
  {
    name: "add_article_note", title: "Add article note",
    description: "Add a note to an owned article.",
    inputSchema: { type: "object", properties: { article_id: id("Owned article ID."), content: { type: "string", maxLength: 20000 } }, required: ["article_id", "content"], additionalProperties: false },
    annotations: WRITE, permission: "library",
  },
  {
    name: "update_article_note", title: "Edit article note",
    description: "Edit an owned article note.",
    inputSchema: { type: "object", properties: { note_id: id("Owned note ID."), content: { type: "string", maxLength: 20000 } }, required: ["note_id", "content"], additionalProperties: false },
    annotations: UPDATE, permission: "library",
  },
  {
    name: "delete_article_note", title: "Delete article note",
    description: "Permanently delete an owned article note. Requires confirm=true.",
    inputSchema: { type: "object", properties: { note_id: id("Owned note ID."), confirm }, required: ["note_id", "confirm"], additionalProperties: false },
    annotations: DELETE, permission: "library",
  },
  {
    name: "create_story", title: "Create tracked story",
    description: `Create a GoodBrief-owned research story or metric tracker. Sources default library-only; explicitly set research_config.sources to web/both for external research. Pass the conversation's relevant context in description/instructions; GoodBrief cannot read your private chat. auto_enrich_schedule is JSON: frequency hourly/daily/weekly/monthly/once/every_x_days, month_interval (January anchored), monthly_type day_of_month/relative_weekday, week_ordinal 1-5 or -1 (last), monthly_day_of_week 0-6, every_x_days and reference_date, timezone (defaults to the personal scheduling zone), hour, days (0=Sunday), day (month), or at (ISO timestamp for once). Scheduling uses the user's keys and may incur charges.`,
    inputSchema: { type: "object", properties: {
      name: { type: "string", maxLength: 200 }, description: { type: "string", maxLength: 10000 }, icon: { type: "string", maxLength: 32 },
      story_type: { type: "string", enum:['narrative','chat','data'] }, auto_enrich_schedule: { type: ["string", "null"], maxLength: 2000, description: `JSON schedule. mode auto with frequency weekly/monthly allocates a stable lightly loaded day; mode fixed or omitted preserves exact timing. Default hour 5, timezone from get_user_settings.schedule_timezone.` }, metric_config: { type: ["object", "null"] },
      research_config: STORY_POLICY_SCHEMA,
    }, required: ["name"], additionalProperties: false },
    annotations: WRITE, permission: "stories",
  },
  {
    name: "update_story", title: "Edit tracked story",
    description: `Edit an owned story, its monitoring prompt, summary, schedule, archive state, or metric configuration. auto_enrich_schedule is a JSON string; mode auto with frequency weekly/monthly chooses a stable lightly loaded day on save (month_interval also supported). Example: {"frequency":"weekly","mode":"auto","hour":5}. Use mode fixed with days (weekly) or day (monthly) to choose exact timing. Omitted mode preserves fixed timing. Null pauses scheduling without deleting history.`,
    inputSchema: { type: "object", properties: {
      story_id: id("Owned story ID."), name: { type: "string", maxLength: 200 }, description: { type: ["string", "null"], maxLength: 10000 },
      icon: { type: "string", maxLength: 32 }, summary: { type: ["string", "null"], maxLength: 100000 }, archived: { type: "boolean" },
      story_type: { type: "string", enum:['narrative','chat','data'] }, auto_enrich_schedule: { type: ["string", "null"], maxLength: 2000, description: `JSON schedule. mode auto chooses a stable lightly loaded day for weekly/monthly intervals; mode fixed or omitted keeps chosen days. Default hour 5, timezone from get_user_settings.schedule_timezone.` }, metric_config: { type: ["object", "null"] },
      research_config: STORY_POLICY_SCHEMA, expected_version:{type:'integer'},
    }, required: ["story_id"], additionalProperties: false },
    annotations: UPDATE, permission: "stories",
  },
  {
    name: "delete_story", title: "Delete tracked story",
    description: "Permanently delete an owned story and its links, chat, metrics, and history. Requires confirm=true.",
    inputSchema: { type: "object", properties: { story_id: id("Owned story ID."), confirm }, required: ["story_id", "confirm"], additionalProperties: false },
    annotations: DELETE, permission: "stories",
  },
  {
    name: "link_article_to_story", title: "Link article to story",
    description: "Link an owned article to an owned story, optionally with notes.",
    inputSchema: { type: "object", properties: { story_id: id("Owned story ID."), article_id: id("Owned article ID."), notes: { type: "string", maxLength: 10000 } }, required: ["story_id", "article_id"], additionalProperties: false },
    annotations: UPDATE, permission: "stories",
  },
  {
    name: "unlink_article_from_story", title: "Unlink article from story",
    description: "Remove an article link from an owned story without deleting either item.",
    inputSchema: { type: "object", properties: { story_id: id("Owned story ID."), article_id: id("Owned article ID.") }, required: ["story_id", "article_id"], additionalProperties: false },
    annotations: UPDATE, permission: "stories",
  },
  {
    name: "add_story_metric", title: "Add story metric point",
    description: "Import a sourced observation into an owned chart. Same-value series/date retries return duplicate; conflicting values require review and never overwrite history. Dimensions and percentage bounds are validated. Finalized-only charts require observation_status=final. No AI or network fetching.",
    inputSchema: { type: "object", properties: {
      story_id: id("Owned story ID."), value: { type: "number" }, recorded_at: { type: "string" },
      dataset_key: { type: "string", maxLength: 64, description: "Chart key from metric_config.datasets; defaults to main. Each chart has its own unit." },
      dimension: { type: ["string", "null"], maxLength: 200 }, source_label: { type: ["string", "null"], maxLength: 500 },
      source_url: { type: ["string", "null"], maxLength: 4000 }, notes: { type: ["string", "null"], maxLength: 5000 },
      observation_status:{type:'string',enum:['final','preliminary','unknown']},
      replace_existing_id:id('Optional existing point ID for an explicit correction. Preserves its previous value/source in revision history. Requires expected_revision.'),
      expected_revision:{type:'integer',minimum:0,maximum:49},
    }, required: ["story_id", "value", "recorded_at"], additionalProperties: false },
    annotations: WRITE, permission: "stories",
  },
  {
    name: "delete_story_metric", title: "Delete story metric point",
    description: "Permanently delete one metric point from an owned story. Requires confirm=true.",
    inputSchema: { type: "object", properties: { story_id: id("Owned story ID."), metric_id: id("Owned metric value ID."), confirm }, required: ["story_id", "metric_id", "confirm"], additionalProperties: false },
    annotations: DELETE, permission: "stories",
  },
  {
    name: "process_podcast_episode", title: "Process podcast episode",
    description: "Transcribe and summarize an owned podcast episode, or regenerate its summary. This uses the user's configured STT and recap keys and can incur provider charges.",
    inputSchema: { type: "object", properties: {
      article_id: id("Owned podcast article ID."), regenerate_summary: { type: "boolean", default: false }, retranscribe: { type: "boolean", default: false },
    }, required: ["article_id"], additionalProperties: false },
    annotations: EXTERNAL, permission: "ai_actions",
  },
];

// Same attachment implementation for the whole library; delivery-only clients
// retain the narrower Agent News restriction and do not gain library access.
writeToolDefinitions.push(...writeToolDefinitions.filter(t=>['prepare_agent_news_attachment','upload_agent_news_attachment','complete_agent_news_attachment'].includes(t.name)).map(t=>({
  ...t,name:t.name.replace('agent_news','article'),title:t.title.replace('Agent News','article'),
  description:t.description.replace(/agent_news/g,'article').replace('owned active Agent News article returned by deliver_content', 'owned article'),permission:'library' as const,
})));

function requiredString(args: Record<string, unknown>, key: string, max: number): string {
  const value = typeof args[key] === "string" ? args[key].trim() : "";
  if (!value) throw new Error(`${key} is required`);
  if (value.length > max) throw new Error(`${key} is too long (maximum ${max} characters)`);
  return value;
}

function optionalString(args: Record<string, unknown>, key: string, max: number): string | null | undefined {
  if (!(key in args)) return undefined;
  if (args[key] === null) return null;
  if (typeof args[key] !== "string") throw new Error(`${key} must be a string or null`);
  const value = args[key].trim();
  if (value.length > max) throw new Error(`${key} is too long (maximum ${max} characters)`);
  return value || null;
}

function uuid(args: Record<string, unknown>, key: string): string {
  const value = requiredString(args, key, 36).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) throw new Error(`${key} must be a UUID`);
  return value;
}

function requireConfirm(args: Record<string, unknown>): void {
  if (args.confirm !== true) throw new Error("confirm must be true for this destructive action");
}

function optionalObject(args: Record<string, unknown>, key: string, max = 20_000): Record<string, unknown> | null | undefined {
  if (!(key in args)) return undefined;
  if (args[key] === null) return null;
  const value = args[key];
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${key} must be an object or null`);
  if (JSON.stringify(value).length > max) throw new Error(`${key} is too large`);
  return value as Record<string, unknown>;
}

function assertHttpUrl(value: string, key = "url"): void {
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new Error(`${key} must be a valid URL`); }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error(`${key} must use http or https`);
  if (parsed.username || parsed.password) throw new Error(`${key} must not contain credentials`);
}

function normalizeXUrl(raw: string, subtype: string | null, config: Record<string, unknown>): string {
  if (subtype === "news") {
    if (raw.startsWith("x-news://")) {
      const encoded = raw.slice("x-news://".length);
      let decoded = "";
      try { decoded = decodeURIComponent(encoded).trim(); } catch { throw new Error("url must contain a valid X news query"); }
      if (!decoded) throw new Error("url must contain an X news query");
      return `x-news://${encoded}`;
    }
    const query = typeof config.news_query === "string" && config.news_query.trim()
      ? config.news_query.trim()
      : raw.trim();
    if (!query || /^https?:\/\//i.test(query)) throw new Error("extraction_config.news_query is required for an X news source");
    return `x-news://${encodeURIComponent(query)}`;
  }
  let handle = raw.replace(/^x:\/\/@?/, "").replace(/^@/, "");
  try {
    const parsed = new URL(raw);
    if (!["x.com", "www.x.com", "twitter.com", "www.twitter.com"].includes(parsed.hostname.toLowerCase())) throw new Error();
    handle = parsed.pathname.split("/").filter(Boolean)[0] || "";
  } catch {
    // A provider identifier such as @gavinsbaker is expected here.
  }
  if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) throw new Error("url must identify an X account handle");
  return `x://@${handle}`;
}

function normalizeFeedUrl(raw: string, feedType: string, subtype: string | null, config: Record<string, unknown>): string {
  if (feedType === "agent_news") {
    if (!/^agent-news:\/\/[0-9a-f-]{36}$/.test(raw)) throw new Error("url must be an Agent News address");
    return raw;
  }
  if (feedType === "youtube") return normalizeYouTubeUrl(raw);
  if (feedType === "x") return normalizeXUrl(raw, subtype, config);
  assertHttpUrl(raw);
  return raw;
}

function usesBrightData(config: Record<string, unknown>): boolean {
  return config.fetch_via === "brightdata" || (config.fetch_article_images === true && config.image_fetch_via !== "direct");
}

async function syncOwnedFeed(userId: string, feedId: string): Promise<SyncResult> {
  const ownedFeed = await resolveFeedForSync(feedId, userId, false);
  if (!ownedFeed) throw new Error("Feed not found");
  if (ownedFeed.feed_type === "x") {
    // X has one renewable cross-entry-point lease in its adapter. Do not hold
    // an extra pool connection/advisory lock while it performs paid HTTP reads.
    const recent = await queryOne(`SELECT 1 FROM feed_sync_status WHERE feed_id=$1 AND last_attempt_at>now()-interval '5 minutes'`, [feedId]);
    if (recent) throw new Error("Feed was synced recently; try again in a few minutes");
    const adapter = resolveFeedAdapter(ownedFeed);
    if (!adapter) throw new Error("This source type has no registered sync adapter");
    const result = await adapter.sync(ownedFeed, { isCron: false, force: false });
    await recordSyncOutcome(feedId, result);
    return result;
  }
  const lockClient = await getPool().connect();
  const lockKey = `mcp-feed-sync:${feedId}`;
  let locked = false;
  try {
    locked = (await lockClient.query(`SELECT pg_try_advisory_lock(hashtext($1)) AS locked`, [lockKey])).rows[0]?.locked === true;
    if (!locked) throw new Error("Feed sync already running");
    const feed = await resolveFeedForSync(feedId, userId, false);
    if (!feed) throw new Error("Feed not found");
    const recent = await lockClient.query(
      `SELECT 1 FROM feed_sync_status WHERE feed_id = $1 AND last_attempt_at > now() - interval '5 minutes'`,
      [feedId],
    );
    if (recent.rowCount) throw new Error("Feed was synced recently; try again in a few minutes");
    const adapter = resolveFeedAdapter(feed);
    if (!adapter) throw new Error("This source type has no registered sync adapter");
    const result = await adapter.sync(feed, { isCron: false, force: false });
    await recordSyncOutcome(feed.id, result);
    return result;
  } finally {
    if (locked) await lockClient.query(`SELECT pg_advisory_unlock(hashtext($1))`, [lockKey]).catch(() => undefined);
    lockClient.release();
  }
}

export async function executeMcpWriteTool(userId: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  if(['run_story','import_story_metrics','add_story_metric'].includes(name)){
    // Tool schemas are discovery, not a trust boundary. Enforce the same closed
    // subset server-side, including nullable JSON-schema unions in point fields.
    type ToolSchema = { type?: string | string[]; properties?: Record<string, ToolSchema>; items?: ToolSchema; [key: string]: unknown };
    const normalize=(schema:ToolSchema):Schema=>{
      if(Array.isArray(schema.type))return {anyOf:schema.type.map((type:string)=>normalize({...schema,type}))};
      return {...schema as Schema,...(schema.properties?{properties:Object.fromEntries(Object.entries(schema.properties).map(([key,value])=>[key,normalize(value)]))}:{}),...(schema.items?{items:normalize(schema.items)}:{})};
    };
    validateControl(args,normalize(writeToolDefinitions.find(tool=>tool.name===name)!.inputSchema));
  }
  const generalAttachment=['prepare_article_attachment','upload_article_attachment','complete_article_attachment'].includes(name);
  if(generalAttachment) {
    validateControl(args,writeToolDefinitions.find(t=>t.name===name)!.inputSchema as unknown as Schema);
    name=name.replace('_article_attachment','_agent_news_attachment');
  }
  if (name === "deliver_content") return deliverAgentNews(userId, args);
  if (name === "prepare_agent_news_attachment" || name === "upload_agent_news_attachment" || name === "complete_agent_news_attachment") {
    try {
      const articleId=uuid(args,"article_id");
      if(name==="prepare_agent_news_attachment") {
        const result=await createAttachmentUpload(userId,articleId,args,!generalAttachment);
        return {upload_id:result.id,url:result.url,headers:result.headers,expires_in:result.expires_in,method:"PUT",inline_upload:{tool:generalAttachment?"upload_article_attachment":"upload_agent_news_attachment",max_bytes:MAX_MCP_ATTACHMENT_BYTES}};
      }
      if(name==="upload_agent_news_attachment") return await uploadAttachmentBytes(userId,articleId,uuid(args,"upload_id"),args,!generalAttachment);
      const result=await completeAttachmentUpload(userId,articleId,uuid(args,"upload_id"),args,!generalAttachment);
      return {status:result.created?"created":"duplicate",attachment:{
        ...result.attachment,uri:`goodbrief://article_attachment/${result.attachment.id}`,
        sha256:await storedAttachmentSha256(userId,articleId,result.attachment.id),sha256_source:"stored_bytes",
        preview_url:attachmentUrl(articleId,result.attachment.id),
      }};
    } catch(e) {
      if(e instanceof AttachmentServiceError) throw new Error(`attachment is not supported: ${e.message}`);
      throw e;
    }
  }
  if (name === "add_feed") {
    const policyError = validateFeedRecapPolicy(args);
    if (policyError) throw new Error(policyError);
    const title = requiredString(args, "title", 200);
    let url = args.feed_type === "agent_news" ? agentNewsUrl() : requiredString(args, "url", 4000);
    let feedType = optionalString(args, "feed_type", 40) || "rss";
    if (!["rss", "youtube", "podcast", "publication", "x", "crawler", "polymarket", "agent_news"].includes(feedType)) throw new Error("Unsupported feed_type");
    let feedSubtype = optionalString(args, "feed_subtype", 100);
    if (feedSubtype === "classifieds") throw new Error("feed_subtype must use create_classifieds_source for classifieds");
    let config = optionalObject(args, "extraction_config") || {};
    if (isYcLaunchesUrl(url)) {
      feedType = "rss";
      feedSubtype = "yc_launches";
    }
    if (feedSubtype === SRF_BILDER_SUBTYPE) {
      if (!isSrfBilderFeedUrl(url)) throw new Error("The SRF Bilder der Woche preset requires the supported SRF feed URL");
      feedType = "rss";
      config = withSrfBilderConfig(config);
    } else if (feedType === "rss" && feedSubtype !== "yc_launches" && config.hydrate_content === undefined) {
      const policy = resolveFeedHydrationPolicy({ feedUrl: url });
      if (!policy.hydrateContent) config = { ...config, ...hydrationPolicyConfig(policy) };
    }
    url = normalizeFeedUrl(url, feedType, feedSubtype, config);
    if (feedType === "publication") {
      const adapter = resolvePublicationAdapter(url, config.publication_adapter);
      if (!adapter.discoverable) throw new Error("Manual publication collections must be created by uploading a PDF");
      config = {
        ...config,
        publication_adapter: adapter.id,
        auto_process: config.auto_process !== false,
        min_hours_between_syncs: typeof config.min_hours_between_syncs === "number" ? config.min_hours_between_syncs : 24,
      };
    }
    if (feedType === "polymarket") {
      const parsed = parsePolymarketUrl(url);
      if (!parsed || parsed.type !== "event") throw new Error("url must be a Polymarket event URL");
      const event = await fetchEventBySlug(parsed.slug);
      if (!event) throw new Error("Polymarket event not found");
      url = `https://polymarket.com/event/${event.slug}`;
      config = {
        ...config,
        event_id: event.id,
        event_slug: event.slug,
        image: event.image || event.icon || null,
        end_date: event.endDate || null,
        frequency: typeof config.frequency === "string" ? config.frequency : "daily",
        hour: typeof config.hour === "number" ? config.hour : 8,
        day_of_week: typeof config.day_of_week === "number" ? config.day_of_week : 1,
        every_x_days: typeof config.every_x_days === "number" ? config.every_x_days : 3,
        reference_date: typeof config.reference_date === "string" ? config.reference_date : new Date().toISOString().slice(0, 10),
        paused: config.paused === true,
      };
    }
    if (usesBrightData(config)) await resolveUserBrightDataCredential(userId);
    if (usesFirecrawl(config, feedType, url)) await resolveUserFirecrawlKey(userId, "mcp-feed-create");
    if (feedType === "x") {
      const error = validateXConfig(config);
      if (error) throw new Error(error);
      if (feedSubtype === "news") config = { x_polling: DEFAULT_X_NEWS_POLLING, ...config };
      await resolveUserXBearerToken(userId);
    }
    const row = await queryOne(
      `INSERT INTO feeds
         (user_id, title, url, category, icon, feed_type, feed_subtype, exclude_from_all,
          include_in_recaps, recap_signal_only, recap_prompt, extraction_config, recap_priority, recap_placement)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14)
       RETURNING id, title, url, category, icon, feed_type, feed_subtype, exclude_from_all,
                 include_in_recaps, recap_signal_only, recap_prompt, extraction_config, recap_priority, recap_placement, created_at`,
      [userId, title, url, optionalString(args, "category", 120) || (feedType === "agent_news" ? "Agent News" : "Uncategorized"), optionalString(args, "icon", 32) || (feedType === "agent_news" ? "🤖" : "📡"),
        feedType, feedSubtype, args.show_in_all_articles === false || feedSubtype === SRF_BILDER_SUBTYPE,
        args.include_in_scheduled_recaps !== false, args.high_signal_only === true,
        optionalString(args, "recap_focus", 4000), JSON.stringify(config), args.recap_priority ?? "normal", args.recap_placement ?? "topics"],
    );
    return { feed: row && mcpWrittenFeed(row) };
  }

  if (name === "update_feed") {
    const policyError = validateFeedRecapPolicy(args);
    if (policyError) throw new Error(policyError);
    const feedId = uuid(args, "feed_id");
    const existing = await queryOne(
      `SELECT feed_type, feed_subtype, extraction_config FROM feeds WHERE id = $1 AND user_id = $2`,
      [feedId, userId],
    );
    if (!existing) throw new Error("Feed not found");
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const key of ["recap_priority", "recap_placement"] as const) {
      if (args[key] !== undefined) { values.push(args[key]); sets.push(`${key} = $${values.length}`); }
    }
    const scalar: Array<[string, string, number]> = [
      ["title", "title", 200], ["url", "url", 4000], ["category", "category", 120], ["icon", "icon", 32], ["recap_focus", "recap_prompt", 4000],
    ];
    if (args.url !== undefined && existing.feed_type === "crawler" && existing.feed_subtype === "classifieds") {
      const { checkCrawlUrl } = await import("../adapterEngine/classifieds/input.js");
      await checkCrawlUrl(args.url);
    }
    for (const [arg, column, max] of scalar) {
      const value = optionalString(args, arg, max);
      if (value === undefined) continue;
      const normalized = arg === "url" && value
        ? normalizeFeedUrl(value, existing.feed_type || "rss", existing.feed_subtype || null, existing.extraction_config || {})
        : value;
      values.push(normalized); sets.push(`${column} = $${values.length}`);
    }
    for (const [arg, column, invert] of [
      ["show_in_all_articles", "exclude_from_all", true],
      ["include_in_scheduled_recaps", "include_in_recaps", false],
      ["high_signal_only", "recap_signal_only", false],
    ] as const) {
      if (typeof args[arg] !== "boolean") continue;
      values.push(invert ? !args[arg] : args[arg]); sets.push(`${column} = $${values.length}`);
    }
    const patch = optionalObject(args, "extraction_config_patch");
    if (patch) {
      if (existing.feed_type === "x") {
        const error = validateXConfig({ ...(existing.extraction_config || {}), ...patch }, patch);
        if (error) throw new Error(error);
      }
      if (patch.paused !== undefined && typeof patch.paused !== "boolean") throw new Error("paused must be a boolean");
      if(!validExpectedInterval(patch))throw new Error('expected_interval_days must be 1–730, or null for the source default');
      const followingOnly = isLocalSourcePolicyPatch(patch);
      const merged = { ...(existing.extraction_config || {}), ...patch };
      if (!followingOnly && usesBrightData(merged)) await resolveUserBrightDataCredential(userId);
      if (!followingOnly && usesFirecrawl(merged, existing.feed_type || "rss", typeof args.url === "string" ? args.url : existing.url)) await resolveUserFirecrawlKey(userId, "mcp-feed-update");
      values.push(JSON.stringify(patch)); sets.push(`extraction_config = COALESCE(extraction_config, '{}'::jsonb) || $${values.length}::jsonb`);
    }
    if (!sets.length) throw new Error("Nothing to update");
    const editsPolicy = args.show_in_all_articles !== undefined || args.include_in_scheduled_recaps !== undefined;
    values.push(feedId, userId);
    const row = await queryOne(
      `UPDATE feeds SET ${sets.join(", ")} WHERE id = $${values.length - 1} AND user_id = $${values.length}
       ${editsPolicy ? "AND "+independentFeedPolicySql : ""}
       RETURNING id, title, url, category, icon, feed_type, feed_subtype, exclude_from_all, include_in_recaps, recap_signal_only, recap_prompt, recap_priority, recap_placement, extraction_config`,
      values,
    );
    if (!row && editsPolicy && await queryOne("SELECT id FROM stories WHERE user_id=$1 AND update_feed_id=$2",[userId,feedId]))
      throw new Error("Use update_story to edit this feed’s visibility and recap inclusion.");
    if (!row) throw new Error("Feed not found");
    return { feed: mcpWrittenFeed(row) };
  }

  if (name === "sync_feed") {
    const feedId = uuid(args, "feed_id");
    const result = await syncOwnedFeed(userId, feedId);
    const { status } = result;
    if (status === "success") return { feed_id: feedId, result: { status, fetched: result.fetched, inserted: result.inserted } };
    if (status === "error") return { feed_id: feedId, result: { status, httpStatus: result.httpStatus, message: "Source sync failed. Check Source Health for details." } };
    return { feed_id: feedId, result: { status } };
  }

  if (name === "delete_feed") {
    requireConfirm(args);
    const row = await queryOne(`DELETE FROM feeds f WHERE id = $1 AND user_id = $2 RETURNING id, ${feedTitleSql} AS title`, [uuid(args, "feed_id"), userId]);
    if (!row) throw new Error("Feed not found");
    return { deleted: true, feed: row };
  }

  if (name === "save_article") {
    const feedId = uuid(args, "feed_id");
    const url = requiredString(args, "url", 4000);
    assertHttpUrl(url);
    const owned = await queryOne(`SELECT id FROM feeds WHERE id = $1 AND user_id = $2`, [feedId, userId]);
    if (!owned) throw new Error("Feed not found");
    const published = optionalString(args, "published_at", 80) || new Date().toISOString();
    if (Number.isNaN(Date.parse(published))) throw new Error("published_at must be an ISO-8601 timestamp");
    const title = optionalString(args, "title", 500) || url;
    const row = await queryOne(
      `INSERT INTO articles (user_id, feed_id, title, url, excerpt, published_at)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (user_id, url) DO NOTHING RETURNING id, title, url, excerpt, published_at, content_source`,
      [userId, feedId, title, url, optionalString(args, "excerpt", 5000), published],
    ) || await queryOne(`SELECT id, title, url, excerpt, published_at, content_source FROM articles WHERE user_id = $1 AND url = $2`, [userId, url]);
    if (!row) throw new Error("Article could not be saved");
    if (row.content_source !== "web") {
      const readable = await fetchReadableArticle(url, {});
      if (readable.usable) {
        await query(`UPDATE articles SET content = $1, content_source = 'web' WHERE id = $2 AND user_id = $3`, [readable.extractedHtml, row.id, userId]);
        row.content_source = "web";
      }
    }
    return { article: { ...row, uri: `goodbrief://article/${row.id}` } };
  }

  if (name === "update_article") {
    const articleId = uuid(args, "article_id");
    const values: unknown[] = [];
    const sets: string[] = [];
    for (const key of ["is_read", "is_starred"] as const) {
      if (typeof args[key] === "boolean") { values.push(args[key]); sets.push(`${key} = $${values.length}`); }
    }
    for (const [key, max] of [["note_folder", 200], ["title", 500], ["excerpt", 5000]] as const) {
      const value = optionalString(args, key, max);
      if (value !== undefined) { values.push(value); sets.push(`${key} = $${values.length}`); }
    }
    if (!sets.length) throw new Error("Nothing to update");
    values.push(articleId, userId);
    const row = await queryOne(`UPDATE articles SET ${sets.join(", ")} WHERE id = $${values.length - 1} AND user_id = $${values.length} RETURNING id, title, url, is_read, is_starred, note_folder, excerpt`, values);
    if (!row) throw new Error("Article not found");
    return { article: { ...row, uri: `goodbrief://article/${row.id}` } };
  }

  if (name === "delete_article") {
    requireConfirm(args);
    const row = await queryOne(`DELETE FROM articles WHERE id = $1 AND user_id = $2 RETURNING id, title`, [uuid(args, "article_id"), userId]);
    if (!row) throw new Error("Article not found");
    return { deleted: true, article: row };
  }

  if (name === "create_tag") {
    const row = await queryOne(`INSERT INTO tags (user_id, name, color) VALUES ($1,$2,$3) RETURNING id, name, color, created_at`, [userId, requiredString(args, "name", 120), optionalString(args, "color", 40)]);
    return { tag: row };
  }

  if (name === "update_tag") {
    const tagId = uuid(args, "tag_id");
    const values: unknown[] = [];
    const sets: string[] = [];
    for (const [key, max] of [["name", 120], ["color", 40]] as const) {
      const value = optionalString(args, key, max);
      if (value !== undefined) { values.push(value); sets.push(`${key} = $${values.length}`); }
    }
    if (!sets.length) throw new Error("Nothing to update");
    values.push(tagId, userId);
    const row = await queryOne(`UPDATE tags SET ${sets.join(", ")} WHERE id = $${values.length - 1} AND user_id = $${values.length} RETURNING id, name, color, created_at`, values);
    if (!row) throw new Error("Tag not found");
    return { tag: row };
  }

  if (name === "delete_tag") {
    requireConfirm(args);
    const row = await queryOne(`DELETE FROM tags WHERE id = $1 AND user_id = $2 RETURNING id, name`, [uuid(args, "tag_id"), userId]);
    if (!row) throw new Error("Tag not found");
    return { deleted: true, tag: row };
  }

  if (name === "set_article_tag") {
    const articleId = uuid(args, "article_id");
    const tagId = uuid(args, "tag_id");
    const owned = await queryOne(`SELECT a.id FROM articles a JOIN tags t ON t.user_id = a.user_id WHERE a.id = $1 AND t.id = $2 AND a.user_id = $3`, [articleId, tagId, userId]);
    if (!owned) throw new Error("Article or tag not found");
    if (args.applied === true) await query(`INSERT INTO article_tags (article_id, tag_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [articleId, tagId]);
    else if (args.applied === false) await query(`DELETE FROM article_tags WHERE article_id = $1 AND tag_id = $2`, [articleId, tagId]);
    else throw new Error("applied must be a boolean");
    return { article_id: articleId, tag_id: tagId, applied: args.applied };
  }

  if (name === "add_article_note") {
    const articleId = uuid(args, "article_id");
    const content = requiredString(args, "content", 20_000);
    if (content.startsWith("__ai_chat__")) throw new Error("content uses a reserved prefix");
    const row = await queryOne(
      `INSERT INTO article_comments (article_id, user_id, content)
       SELECT $1,$2,$3 WHERE EXISTS (SELECT 1 FROM articles WHERE id = $1 AND user_id = $2)
       RETURNING id, article_id, content, created_at, updated_at`,
      [articleId, userId, content],
    );
    if (!row) throw new Error("Article not found");
    return { note: row };
  }

  if (name === "update_article_note") {
    const content = requiredString(args, "content", 20_000);
    if (content.startsWith("__ai_chat__")) throw new Error("content uses a reserved prefix");
    const row = await queryOne(
      `UPDATE article_comments SET content = $1, updated_at = now()
       WHERE id = $2 AND user_id = $3 AND left(content, length('__ai_chat__')) <> '__ai_chat__'
       RETURNING id, article_id, content, created_at, updated_at`,
      [content, uuid(args, "note_id"), userId],
    );
    if (!row) throw new Error("Note not found");
    return { note: row };
  }

  if (name === "delete_article_note") {
    requireConfirm(args);
    const row = await queryOne(
      `DELETE FROM article_comments
       WHERE id = $1 AND user_id = $2 AND left(content, length('__ai_chat__')) <> '__ai_chat__'
       RETURNING id, article_id`,
      [uuid(args, "note_id"), userId],
    );
    if (!row) throw new Error("Note not found");
    return { deleted: true, note: row };
  }

  if(name==="run_story") {
    const run=await queueStoryRun(userId,uuid(args,"story_id"),requiredString(args,"request_id",200),'manual',optionalString(args,'dataset_key',64)||undefined,(args.mode||'all') as 'all'|'report'|'charts');
    await dispatchStoryRun(run.id);
    return run;
  }
  if (name === "create_story" || name === "update_story") {
    const {story_id,...input}=args;
    const row=await saveStory(userId,input,name==="update_story"?uuid(args,"story_id"):undefined);
    return {story:{...row,uri:`goodbrief://story/${row.id}`}};
  }
  if (name === "delete_story") {
    requireConfirm(args);
    const storyId = uuid(args, "story_id");
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      const owned = await client.query(`SELECT id, name FROM stories WHERE id = $1 AND user_id = $2 FOR UPDATE`, [storyId, userId]);
      if (!owned.rowCount) { await client.query("ROLLBACK"); throw new Error("Story not found"); }
      for (const table of ["story_articles", "dataset_automations", "story_chat_messages", "story_metric_values", "story_summary_history"]) {
        await client.query(`DELETE FROM ${table} WHERE story_id = $1`, [storyId]);
      }
      await client.query(`DELETE FROM stories WHERE id = $1 AND user_id = $2`, [storyId, userId]);
      await client.query("COMMIT");
      return { deleted: true, story: owned.rows[0] };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  if (name === "link_article_to_story") {
    const storyId = uuid(args, "story_id");
    const articleId = uuid(args, "article_id");
    const notes = optionalString(args, "notes", 10_000) || "";
    const row = await queryOne(
      `INSERT INTO story_articles (story_id, article_id, user_id, notes)
       SELECT $1,$2,$3,$4 WHERE EXISTS (SELECT 1 FROM stories WHERE id=$1 AND user_id=$3)
         AND EXISTS (SELECT 1 FROM articles WHERE id=$2 AND user_id=$3)
       ON CONFLICT (story_id, article_id) DO UPDATE SET notes=EXCLUDED.notes
       RETURNING id, story_id, article_id, notes, created_at`,
      [storyId, articleId, userId, notes],
    );
    if (!row) throw new Error("Story or article not found");
    await query(`UPDATE stories SET updated_at = now() WHERE id = $1 AND user_id = $2`, [storyId, userId]);
    return { link: row };
  }

  if (name === "unlink_article_from_story") {
    const storyId = uuid(args, "story_id");
    const articleId = uuid(args, "article_id");
    const result = await query(`DELETE FROM story_articles WHERE story_id=$1 AND article_id=$2 AND user_id=$3`, [storyId, articleId, userId]);
    return { unlinked: (result.rowCount || 0) > 0, story_id: storyId, article_id: articleId };
  }

  if (name === "add_story_metric") {
    return saveMetricObservation(userId,uuid(args,'story_id'),args);
  }
  if(name==='import_story_metrics'){
    if(!Array.isArray(args.points)||args.points.length<1||args.points.length>100)throw new Error('Use between 1 and 100 observations');
    const storyId=uuid(args,'story_id'),outcomes=[];
    for(const [index,point] of args.points.entries()){
      try {const saved=await saveMetricObservation(userId,storyId,point);outcomes.push({index,status:saved.status,metric_id:saved.metric.id});}
      catch{outcomes.push({index,status:'rejected',error:'Observation not imported. Check chart ownership, series, period, source evidence, finalized-only policy and conflicting values.'});}
    }
    return {outcomes,complete:outcomes.every(row=>row.status!=='rejected')};
  }

  if (name === "delete_story_metric") {
    requireConfirm(args);
    const storyId = uuid(args, "story_id");
    const metricId = uuid(args, "metric_id");
    const row = await queryOne(`DELETE FROM story_metric_values WHERE id=$1 AND story_id=$2 AND user_id=$3 RETURNING id, story_id`, [metricId, storyId, userId]);
    if (!row) throw new Error("Metric value not found");
    return { deleted: true, metric: row };
  }

  if (name === "process_podcast_episode") {
    const articleId = uuid(args, "article_id");
    const recent = await queryOne(
      `SELECT 1 FROM mcp_usage
       WHERE user_id = $1 AND tool_name = 'process_podcast_episode' AND target_id = $2
         AND status = 'ok' AND created_at > now() - interval '10 minutes'`,
      [userId, articleId],
    );
    if (recent) throw new Error("Episode was processed recently; try again in a few minutes");
    const result = await processPodcastEpisode({
      articleId, userId,
      regenerateSummary: args.regenerate_summary === true,
      retranscribe: args.retranscribe === true,
      executionMode: "interactive",
    });
    return { processed: true, ...result };
  }

  throw new Error(`Unknown tool: ${name}`);
}
