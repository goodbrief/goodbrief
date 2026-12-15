import { audioStatusSql } from "../recapAudio/episodes.js";
import { allFieldsCompatible, latestIssueRecord, listingRecordParents, recordFields } from "../adapterEngine/listingHistory.js";
import { bindingParents, recordArticleGuard, recordParents } from "../adapterEngine/persistence.js";
import { recordFilterSql } from "../adapterEngine/recordSearch.js";
import { searchFilterSchema, type SearchFilter } from "../adapterEngine/recordService.js";
import type { Definition } from "../adapterEngine/types.js";
import { array,validateControl } from "./mcpControlSchema.js";
import { feedTitleSql, mcpFeedDisplay, mcpFeedSettingKeys, mcpFeedSettings } from "./mcpFeedProjection.js";
import { userTimeZone } from "./scheduleTimeZone.js";
import { scheduleTimeZone } from "./cloudResources.js";
import { newsletters } from "../adapters/registry.js";
import { createHash } from "node:crypto";
import {USER_SETTINGS_KEYS,projectSettings} from './mcpControlSchema.js';
import {DEFAULT_MODEL_PREFERENCES} from './aiModels.js';
import {DEFAULT_FEATURE_PROMPTS} from './featurePrompts.js';
import {DEFAULT_PROMPTS} from './prompts.js';
import { queryOne, queryRows } from "./mcpReadDb.js";
import { headlineParts, buildSearchMatchesSql, rankedArticleCandidatesSql } from "./articleSearch.js";
import { attachmentEvidence, attachmentUrl, getAttachmentPreview } from "./attachmentPreview.js";
import { libraryResources, libraryKinds, searchableLibraryKinds, libraryResource, libraryResourceSql, librarySearchSql, librarySearchExpression, libraryEvidenceSql, canReadResource, requireResourceScope } from "./mcpLibraryResources.js";
import type { McpScope } from "./mcpAuth.js";
import type { ToolDefinition } from "./mcpTools.js";
import { MCP_CONTENT_SAFETY } from "./mcpUntrustedContent.js";
import { readSourceHealth } from './mcpHealthTools.js';
import { readXUsage } from "./xUsage.js";
import {metricDataset} from './metricDatasets.js';
import {observationEligibility} from './metricObservations.js';
import {readRecapStatus} from './recapStatus.js';
import { sanitizeEmailHtml } from "./emailHtml.js";
import { stripInvisibleUnicode } from "./previewText.js";

async function sanitizeNewsletterPayload(payload: unknown): Promise<Record<string, unknown>> {
  if (!payload || typeof payload !== "object") return {};
  const record = { ...(payload as Record<string, unknown>) };
  if (typeof record.html_body === "string") record.html_body = await sanitizeEmailHtml(record.html_body);
  if (typeof record.text_body === "string") record.text_body = stripInvisibleUnicode(record.text_body);
  if (typeof record.subject === "string") record.subject = stripInvisibleUnicode(record.subject);
  return record;
}

type Args = Record<string, unknown>;
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const uuidPattern = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const id = { type: "string", pattern: uuidPattern };
const pageProperties = {
  include_total: { type: "boolean", default: false, description: "Optional exact full-collection count. Off by default so a first page never waits for a full count. total_count is null when not calculated; use has_more/next_cursor to enumerate completely." },
  limit: { type: "integer", minimum: 1, maximum: 100, default: 25 },
  cursor: { type: "string", maxLength: 4096, description: "Opaque next_cursor from the previous response. Keep all other arguments unchanged." },
};
const articleFilters = {
  tag_id: id,
  tag_name: { type: "string", maxLength: 120, description: "Exact tag name, not a keyword or inferred topic. Unknown tags are errors." },
  tag_ids: { type: "array", items: id, maxItems: 30, description: "Article must have EVERY supplied tag (AND)." },
  feed_id: id, story_id: id,
  source_type: { type: "string", enum: ["rss", "youtube", "podcast", "publication", "x", "crawler", "polymarket", "newsletter", "notes", "agent_news"] },
  is_read: { type: "boolean" }, is_starred: { type: "boolean" },
  date_field: { type: "string", enum: ["published_at", "saved_at"], default: "published_at", description: "Date used for filtering and newest-first ordering. saved_at means article ingestion, NOT tag assignment. Tag assignment timestamps are not recorded." },
  since: { type: "string", format: "date-time", description: "Inclusive lower bound; ISO-8601 with timezone." },
  before: { type: "string", format: "date-time", description: "Exclusive upper bound; ISO-8601 with timezone." },
};
const def = (name: string, description: string, scopes: McpScope[], properties: Args, required: string[] = []): ToolDefinition & { scopes: McpScope[] } => ({
  name, title: name.replaceAll("_", " "), description, scopes, annotations,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
});

const readScopes: McpScope[] = ["articles:read", "recaps:read", "stories:read", "transcripts:read", "settings:read"];
const searchKinds = ["article","recap","story",...searchableLibraryKinds];
export const readToolDefinitions = [
  def('get_recap_status','Read your own current recap execution status, scheduled slot, attempt count, retry time and uncertain provider usage. Queued is not completed. No checkpoint text, tokens, secrets or other users. Stopped runs require explicit user consent before generate_recap scheduled=true retryFailed=true.', ['recaps:read'],{}),
  def('get_x_usage','Read your own X API request attempts and returned News/posts/users/media by source and operation. 7/30/90 UTC days, only since tracking was enabled. Counts include repeated reads; not invoice units or guaranteed billable costs. No provider payloads, tokens or other users.', ['articles:read'], { days: { type:'integer',enum:[7,30,90],default:30 },feed_id:id }),
  def('get_user_settings','Read saved non-secret personal AI models, prompts, recap schedules/delivery, audio preferences and personal budgets, the stored settings.time_zone and effective schedule_timezone, plus canonical feature model/prompt defaults. settings:read required. No keys, credential presence, access grants, tokens or admin configuration. The aggregate update merges supplied fields. market_tickers projects the canonical watchlist.', ['settings:read'],{}),
  def('list_user_notifications','Read your own processing and personal-key notifications, including delivery state, pending retries and recovery notices. Paginated over retained history; never returns administrator incidents, security records, raw errors or credentials. Requires settings:read; article/story/recap details also require their respective read scopes. Use get_source_health and apply_source_health_decisions for current status and permitted recovery actions; an old notification is not proof the problem still exists.', ['settings:read'],pageProperties),
  def('get_source_health','Read current source reliability, silent newsletters/feeds, suspended work, cleanup deadlines, review settings and recent lifecycle history. No network probes or writes. 7/30/90-day statistics; recent history limits are explicit, not a complete audit export. Stories require stories:read, usage requires settings:read, recap counts require recaps:read. Use work_key/version for safe cleanup decisions. Silence is not proof a source is dead.', ['articles:read'], {days:{type:'integer',enum:[7,30,90],default:90}}),
  def("search", `Search all retained owned content: articles${newsletters.length ? " including " + newsletters.map(n => n.sourceLabel).join(", ") : ""}, attached filenames/extracted document text, article chats/transcripts, notes, recaps, stories, story chat/history/metrics, snapshots, structured PDF issues, archived newsletters${newsletters.map(n => ", " + n.libraryLabel).join("")} and structured entries. Attachment matches include attachment_uri and preview_url; use preview_attachment for exact passage/page locations. Indexed full-text matching, not arbitrary substring matching. No implicit date cutoff. Article filters restrict to article results. Tags mean actual membership. Credentials/admin data excluded.`, readScopes, {
    ...pageProperties, ...articleFilters, query: { type: "string", maxLength: 500 },
    types: { type: "array", items: { type: "string", enum: searchKinds }, minItems: 1, maxItems: searchKinds.length },
    sort: { type: "string", enum: ["relevance", "newest"], default: "newest", description: "Newest first by default, like the app. Relevance explicitly ranks every match and can exceed the read budget for very broad terms." },
  }, ["query"]),
  def("list_articles", "Enumerate exact owned article collections, including tag membership. Verify applied_filters contains your requested tag; stale clients may drop new arguments. Newest first, with total_count, has_more and next_cursor. Follow every page for a complete collection. Dates are publication or saving dates; historical tag-assignment dates are unavailable.", ["articles:read"], { ...pageProperties, ...articleFilters }),
  def("list_recent_articles", "Compatibility alias for list_articles: exact filters, actual tags, newest-first ordering and pagination.", ["articles:read"], { ...pageProperties, ...articleFilters }),
  def("fetch", "Fetch any owned goodbrief:// URI returned by search or list tools. Article fetches list their private attachments; article_attachment URIs expose stored extracted text, not binary files. Library/history resources return complete allowlisted records as chunked JSON text (content_format=json): concatenate content chunks before JSON.parse. Follow content_next_offset until null. Transcript records require both article and transcript scopes. No arbitrary URL fetching.", readScopes, {
    uri: { type: "string" }, content_offset: { type: "integer", minimum: 0 }, content_limit: { type: "integer", minimum: 1000, maximum: 50000, default: 50000 },
    include_transcript: { type: "boolean", default: false }, transcript_offset: { type: "integer", minimum: 0 },
    transcript_limit: { type: "integer", minimum: 1000, maximum: 20000, default: 12000 },
  }, ["uri"]),
  def("preview_attachment", "Read a bounded passage of an owned article attachment with highlighted search evidence, a revision-bound UTF-16 text offset, PDF page when available, and a normal-login GoodBrief preview link. query uses the same full-text matching as search. Continue with next_offset/previous_offset; use location.revision with offset to detect reindexing. Opt-in OCR text is included when available; check ocr_status and verify generated text against the original. This does not run OCR, download binaries or grant write access.", ["articles:read"], {
    attachment_id:id,query:{type:"string",maxLength:500},offset:{type:"integer",minimum:0,maximum:1000000},revision:{type:"string",pattern:"^[a-f0-9]{20}$"},
  },["attachment_id"]),
  def("describe_library", "Discover all supported history collections, scopes, pagination and exclusions. Only collections allowed by this connection are shown.", readScopes, {}),
  def("list_library_records", "Enumerate ALL retained records of one supported collection, newest first. No implicit date cutoff. Follow next_cursor until null. Lists are previews; fetch each returned URI for complete chunked JSON. Use describe_library for coverage. Parent filters are exact; unsupported filters fail.", readScopes, {
    ...pageProperties, collection: { type: "string", enum: libraryKinds }, article_id:id,story_id:id,feed_id:id,entry_id:id,
    ...(libraryKinds.includes("adapter_record") ? {binding_id:id,filters:array(searchFilterSchema,8),until:articleFilters.before} : {}),
    query:{type:"string",maxLength:500,description:"Optional indexed full-text query on searchable collections; use describe_library to check support."},
    since:articleFilters.since,before:articleFilters.before,
  }, ["collection"]),
  def("list_tags", "List owned tags with exact article counts. Paginated; use a returned tag ID with list_articles to retrieve membership.", ["articles:read"], pageProperties),
  def("list_feeds", "List owned sources with recap participation/focus, allowlisted processing settings and sync timestamps. Private credentials and arbitrary extraction config are never exposed.", ["articles:read"], pageProperties),
  def("list_recaps", "List paginated scheduled and episode recaps. Use fetch and content_next_offset for complete content.", ["recaps:read"], pageProperties),
  def("list_stories", "List paginated tracked stories; fetch for summaries and list_story_articles for complete linked collections.", ["stories:read"], pageProperties),
  def('list_story_runs','Read owned story activity and safe result previews. Full reports and evidence are available as story_run records via list_library_records and fetch. Paginate using next_cursor; no date cutoff. Generated reports also have normal article links.',['stories:read'],{story_id:id,cursor:{type:'string'},limit:{type:'integer',minimum:1,maximum:100}}),
  def("list_story_articles", "List all articles linked to an owned story, newest first, with pagination and tags. Requires both story and article read access.", ["stories:read"], { ...pageProperties, story_id: id }, ["story_id"]),
  def("list_article_notes", "Read paginated user-authored notes on an owned article, oldest first. AI chat messages are excluded. Long notes can be continued with text_offset and text_next_offset.", ["articles:read"], { ...pageProperties, article_id: id, text_offset: { type: "integer", minimum: 0 }, text_limit: { type: "integer", minimum: 1000, maximum: 20000, default: 12000 } }, ["article_id"]),
  def("list_article_chat", "Read an owned article's saved user/assistant conversation, oldest first. Optional message_id fetches exact search evidence. Paginated; long messages also have text_next_offset. Saved assistant statements are not verified article facts.", ["articles:read"], { ...pageProperties, article_id: id, message_id: id, text_offset: { type: "integer", minimum: 0 }, text_limit: { type: "integer", minimum: 1000, maximum: 20000, default: 12000 } }, ["article_id"]),
  def("list_story_metrics", "Read paginated chart values, evidence and eligibility warnings. Optional dataset_key filters one chart. Excluded preliminary observations remain in history but must not be plotted as finalized. Never aggregate different datasets or units.", ["stories:read"], { ...pageProperties, story_id: id,dataset_key:{type:'string',pattern:'^[a-z][a-z0-9_-]{0,63}$'} }, ["story_id"]),
];

export function parseGoodBriefUri(value: unknown): { kind: string; id: string } | null {
  const match = /^goodbrief:\/\/([a-z_]+)\/([0-9a-f-]+)$/i.exec(String(value || ""));
  if (!match) return null;
  const kind=match[1].toLowerCase(), resource=libraryResource(kind), id=match[2].toLowerCase();
  if (!resource && !["article","recap","story"].includes(kind)) return null;
  if (!(resource?.numericId ? /^[1-9][0-9]{0,18}$/.test(id) : new RegExp(uuidPattern).test(id))) return null;
  return {kind,id};
}
function scope(scopes: Set<string>, value: McpScope) {
  if (!scopes.has(value)) throw new Error(`Missing OAuth scope: ${value}`);
}
export function int(value: unknown, fallback: number, max: number, min = 0): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) throw new Error("pagination must be a valid integer within bounds");
  return Math.min(value, max);
}
function uuid(value: unknown, key: string): string {
  if (typeof value !== "string" || !new RegExp(uuidPattern).test(value)) throw new Error(`${key} must be a UUID`);
  return value.toLowerCase();
}
function text(value: unknown, key: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`${key} must be non-empty text up to ${max} characters`);
  return value.trim();
}
function schemaArgs(name: string, args: Args) {
  const definition = readToolDefinitions.find(d => d.name === name);
  if (!definition) throw new Error(`Unknown tool: ${name}`);
  const allowed = definition.inputSchema.properties as Args;
  if (Array.isArray(args)) throw new Error("arguments must be an object");
  for (const key of Object.keys(args)) if (!(key in allowed)) throw new Error("arguments must be limited to this tool's documented fields");
}
function bind(params: unknown[], value: unknown) { params.push(value); return `$${params.length}`; }
function appliedFilters(args: Args) {
  return { date_field: "published_at", ...Object.fromEntries(Object.keys(articleFilters)
    .filter(key => args[key] !== undefined).map(key => [key, args[key]])) };
}
const epoch = (field: string) => `COALESCE(EXTRACT(EPOCH FROM ${field}),0)`;
export const recapSearchExpression = "COALESCE(d.content,'')";
export const storySearchExpression = "COALESCE(s.name,'') || ' ' || COALESCE(s.description,'') || ' ' || COALESCE(s.summary,'')";
export const articleTagsSql = `COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'name',t.name) ORDER BY t.name,t.id)
  FROM article_tags at JOIN tags t ON t.id=at.tag_id AND t.user_id=a.user_id
  WHERE at.article_id=a.id),'[]'::jsonb)`;
const articleFields = `a.id,a.title,a.excerpt,a.url,a.published_at,a.created_at AS saved_at,a.feed_id,
  a.is_read,a.is_starred,a.content_source,${feedTitleSql} AS source,f.feed_type,COALESCE(f.feed_type,'rss') AS source_type,
  ${articleTagsSql} AS tags`;

// Keyset cursors carry only ordering positions. The fingerprint prevents accidental
// reuse across users/scopes/filters. Authorization NEVER depends on cursor contents.
function cursorState(userId:string,scopes:Set<string>,name:string,args:Args) {
  if(args.include_total!==undefined && typeof args.include_total!=="boolean") throw new Error("include_total must be a boolean");
  const fingerprint = createHash("sha256").update(JSON.stringify([userId, [...scopes].sort(), name,
    Object.keys(args).filter(k => k !== "cursor").sort().map(k => [k, args[k]])])).digest("hex");
  let after: unknown[] | null = null;
  if (args.cursor !== undefined) {
    try {
      if (typeof args.cursor !== "string" || args.cursor.length > 4096) throw new Error();
      const parsed = JSON.parse(Buffer.from(args.cursor, "base64url").toString());
      if (parsed.v !== 1 || parsed.f !== fingerprint || !Array.isArray(parsed.p) || parsed.p.length > 8) throw new Error();
      after = parsed.p;
    } catch { throw new Error("cursor must be a valid continuation for the same tool, account and filters"); }
  }
  return {fingerprint,after};
}
interface PageRow extends Record<string, unknown> {
  id?: string;
  type?: string;
  dataset_key?: string;
  data?: Record<string, unknown>;
  _cursor?: unknown[];
}

function pageResult(raw:PageRow[],limit:number,fingerprint:string,total:number|null) {
  const hasMore=raw.length>limit, visible=raw.slice(0,limit);
  const next=hasMore ? Buffer.from(JSON.stringify({v:1,f:fingerprint,p:visible[visible.length-1]._cursor})).toString("base64url") : null;
  return {rows:visible.map(({_cursor,...row})=>row),total_count:total,total_count_exact:total!==null,has_more:hasMore,next_cursor:next};
}
export async function readPage(userId: string, scopes: Set<string>, name: string, args: Args, sql: string, params: unknown[], defaultLimit = 25, order: "_cursor" | "occurred_at DESC,id" = "_cursor") {
  const limit = int(args.limit, defaultLimit, 100, 1);
  const {fingerprint,after}=cursorState(userId,scopes,name,args);
  const position = bind(params, after === null ? null : JSON.stringify(after));
  const size = bind(params, limit + 1);
  // Inline each use: COUNT can discard projections (tags/content/snippets), while
  // the page can defer expensive projections until after its bounded sort/limit.
  // MATERIALIZED would build every article payload even for a one-row request.
  const envelope = await queryOne<{rows:PageRow[];total_count:number | null}>(`WITH items AS NOT MATERIALIZED (${sql}), page AS (
    SELECT * FROM items WHERE (${position}::jsonb IS NULL OR _cursor > ${position}::jsonb)
    ORDER BY ${order} LIMIT ${size}
  ) SELECT ${args.include_total ? "(SELECT count(*)::int FROM items)" : "NULL::int"} AS total_count,
    COALESCE((SELECT jsonb_agg(to_jsonb(page) ORDER BY _cursor) FROM page),'[]'::jsonb) AS rows`, params);
  const raw = envelope?.rows || [];
  const total=envelope?.total_count!=null ? Number(envelope.total_count) : !after && raw.length<=limit ? raw.length : null;
  return pageResult(raw,limit,fingerprint,total);
}

async function articleWhere(userId: string, args: Args, params: unknown[]) {
  const where = ["a.user_id=$1", "f.user_id=$1"];
  const tags = new Set<string>();
  if (args.tag_ids !== undefined) {
    if (!Array.isArray(args.tag_ids) || args.tag_ids.length > 30) throw new Error("tag_ids must be an array of up to 30 UUIDs");
    for (const value of args.tag_ids) tags.add(uuid(value, "tag_ids"));
  }
  if (args.tag_id !== undefined) tags.add(uuid(args.tag_id, "tag_id"));
  if (args.tag_name !== undefined) {
    const tag = await queryOne("SELECT id FROM tags WHERE user_id=$1 AND name=$2", [userId, text(args.tag_name, "tag_name", 120)]);
    if (!tag) throw new Error("Tag not found");
    tags.add(tag.id);
  }
  if (tags.size) {
    const owned = await queryRows("SELECT id FROM tags WHERE user_id=$1 AND id=ANY($2::uuid[])", [userId, [...tags]]);
    if (owned.length !== tags.size) throw new Error("Tag not found");
    // Separate semijoins preserve AND membership without an aggregate whose
    // cardinality estimate can force thousands of random article heap reads.
    for(const tag of tags) where.push(`EXISTS (SELECT 1 FROM article_tags at JOIN tags t ON t.id=at.tag_id AND t.user_id=$1
      WHERE at.article_id=a.id AND at.tag_id=${bind(params,tag)}::uuid)`);
  }
  if (args.feed_id !== undefined) where.push(`a.feed_id=${bind(params, uuid(args.feed_id, "feed_id"))}::uuid`);
  if (args.story_id !== undefined) where.push(`EXISTS (SELECT 1 FROM story_articles sa JOIN stories st ON st.id=sa.story_id AND st.user_id=$1
    WHERE sa.article_id=a.id AND sa.user_id=$1 AND sa.story_id=${bind(params, uuid(args.story_id, "story_id"))}::uuid)`);
  if (args.source_type !== undefined) {
    const allowed = (articleFilters.source_type.enum as readonly string[]);
    if (typeof args.source_type !== "string" || !allowed.includes(args.source_type)) throw new Error("source_type must be a supported type");
    where.push(`COALESCE(f.feed_type,'rss')=${bind(params, args.source_type)}`);
  }
  for (const key of ["is_read", "is_starred"]) if (args[key] !== undefined) {
    if (typeof args[key] !== "boolean") throw new Error(`${key} must be a boolean`);
    where.push(`a.${key}=${bind(params, args[key])}`);
  }
  if (args.date_field !== undefined && !["published_at", "saved_at"].includes(String(args.date_field))) throw new Error("date_field must be published_at or saved_at; tag assignment dates are unavailable");
  const date = args.date_field === "saved_at" ? "a.created_at" : "a.published_at";
  for (const key of ["since", "before"]) if (args[key] !== undefined) {
    const value = text(args[key], key, 40);
    if (!/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error(`${key} must be an ISO-8601 timestamp with timezone`);
    where.push(`${date}${key === "since" ? ">=" : "<"}${bind(params, value)}::timestamptz`);
  }
  if (args.since && args.before && Date.parse(String(args.since)) >= Date.parse(String(args.before))) throw new Error("before must be later than since");
  return { where: where.join(" AND "), date };
}

// Select only indexed IDs/dates before loading excerpts and computing tags.
// JSON cursor expressions are transport, NEVER the article ORDER BY key.
async function readArticlePage(userId:string,scopes:Set<string>,name:string,args:Args,filter:{where:string;date:string},params:unknown[]) {
  const limit=int(args.limit,25,100,1);
  const {fingerprint,after}=cursorState(userId,scopes,name+":native-v2",args);
  const baseParams=[...params];
  let continuation="",nullContinuation="";
  if(after) {
    if(after.length!==2 || (after[0]!==null && (typeof after[0]!=="string" || !Number.isFinite(Date.parse(after[0]))))) throw new Error("cursor must contain a valid article date");
    const articleId=bind(params,uuid(after[1],"cursor article ID"));
    if(after[0]===null) {continuation="AND false";nullContinuation=`AND a.id<${articleId}::uuid`;}
    else {
      const date=bind(params,after[0]);
      continuation=`AND (${filter.date},a.id)<(${date}::timestamptz,${articleId}::uuid)`;
    }
  }
  const size=bind(params,limit+1);
  const raw=await queryRows(`WITH dated AS MATERIALIZED (
    SELECT a.id,${filter.date} AS date FROM articles a JOIN feeds f ON f.id=a.feed_id
    WHERE ${filter.where} AND ${filter.date} IS NOT NULL ${continuation}
    ORDER BY ${filter.date} DESC NULLS LAST,a.id DESC LIMIT ${size}
  ), undated AS MATERIALIZED (
    SELECT a.id,${filter.date} AS date FROM articles a JOIN feeds f ON f.id=a.feed_id
    WHERE ${filter.where} AND ${filter.date} IS NULL ${nullContinuation}
    ORDER BY a.id DESC LIMIT GREATEST(0,${size}-(SELECT count(*) FROM dated))
  ), selected AS MATERIALIZED (
    SELECT * FROM dated UNION ALL SELECT * FROM undated
  ) SELECT ${articleFields},jsonb_build_array(to_char(selected.date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),a.id) AS _cursor
    FROM selected JOIN articles a ON a.id=selected.id AND a.user_id=$1
    JOIN feeds f ON f.id=a.feed_id AND f.user_id=$1
    ORDER BY selected.date DESC NULLS LAST,selected.id DESC`,params);
  const count=args.include_total ? await queryOne(`SELECT count(*)::int AS total_count FROM articles a JOIN feeds f ON f.id=a.feed_id WHERE ${filter.where}`,baseParams) : null;
  const total=count ? Number(count.total_count) : !after && raw.length<=limit ? raw.length : null;
  return pageResult(raw,limit,fingerprint,total);
}

export function chunk(value: unknown, prefix: string, args: Args, fallback = 50000, max = 50000) {
  const full = String(value || "");
  const offset = int(args[`${prefix}_offset`], 0, Number.MAX_SAFE_INTEGER);
  const limit = int(args[`${prefix}_limit`], fallback, max, 1000);
  const end = Math.min(offset + limit, full.length);
  return { [prefix]: full.slice(offset, end), [`${prefix}_offset`]: offset,
    [`${prefix}_next_offset`]: end < full.length ? end : null,
    [`${prefix}_total_chars`]: full.length, [`${prefix}_truncated`]: end < full.length };
}
function article(row: Record<string, unknown> & { id?: string; tags?: unknown[] }) { return { ...row, uri: `goodbrief://article/${row.id}`, tags: row.tags || [] }; }
async function owned(userId: string, kind: "article" | "story", value: unknown) {
  const key = `${kind}_id`;
  const resourceId = uuid(value, key);
  const row = await queryOne(`SELECT id${kind === "story" ? ",metric_config" : ""} FROM ${kind === "article" ? "articles" : "stories"} WHERE id=$1 AND user_id=$2`, [resourceId, userId]);
  if (!row) throw new Error(kind === "article" ? "Article not found" : "Story not found");
  return row;
}

export async function executeReadTool(userId: string, scopes: Set<string>, name: string, args: Args) {
  if(name==='list_story_runs') {
    schemaArgs(name,args);
    scope(scopes,'stories:read');
    const page=await listStoryRuns(userId,args.story_id===undefined?undefined:uuid(args.story_id,'story_id'),args.cursor as string|undefined,int(args.limit,30,100));
    return {...page,next_cursor:page.next_before,has_more:!!page.next_before,total_count:null};
  }
  schemaArgs(name, args);
  if(name==='get_source_health')return readSourceHealth(userId,scopes,args);
  if(name==='get_user_settings') {
    scope(scopes,'settings:read');
    const row=await queryOne(`SELECT jsonb_build_object(${USER_SETTINGS_KEYS.map(k => k === "market_tickers" ? "'market_tickers',coalesce(preferences#>'{market_watchlist,tickers}',preferences->'market_tickers')" : `'${k}',preferences->'${k}'`).join(',')}) AS settings FROM profiles WHERE user_id=$1`,[userId]);
    const settings = {time_zone: null, ...row?.settings};
    return {settings:projectSettings(settings),defaults:{models:DEFAULT_MODEL_PREFERENCES,prompts:DEFAULT_FEATURE_PROMPTS,recap_prompts:DEFAULT_PROMPTS},schedule_timezone:userTimeZone(settings, scheduleTimeZone)};
  }
  if(name==='list_user_notifications') {
    scope(scopes,'settings:read');
    return readPage(userId,scopes,name,args,`SELECT id,created_at,
      CASE WHEN function_name='processing-failure-notification' THEN 'processing' ELSE 'personal_key' END kind,
      CASE WHEN function_name='processing-failure-notification' THEN details->>'title' ELSE 'Personal API key needs attention' END title,
      CASE WHEN function_name='processing-failure-notification' THEN details->>'reason' ELSE details->>'alert_category' END reason,
      details->>'outcome' outcome,details->>'next_retry_at' next_retry_at,
      details->>'article_id' article_id,details->>'story_id' story_id,
      coalesce(details->>'delivery',CASE WHEN alert_sent_at IS NOT NULL THEN 'sent' ELSE 'not_confirmed' END) delivery,
      alert_sent_at AS provider_accepted_at,
      jsonb_build_array(-extract(epoch FROM created_at),id::text) _cursor
      FROM error_logs WHERE user_id=$1
      AND (function_name='processing-failure-notification' OR details->>'alert_target'='user')
      AND function_name IS DISTINCT FROM 'admin-action-notification'
      AND ($2::boolean OR NOT(details ? 'story_id') OR details->>'story_id' IS NULL)
      AND ($3::boolean OR NOT(details ? 'article_id') OR details->>'article_id' IS NULL)
      AND ($4::boolean OR function_name<>'processing-failure-notification' OR details->>'story_id' IS NOT NULL OR details->>'article_id' IS NOT NULL)`,
      [userId,scopes.has('stories:read'),scopes.has('articles:read'),scopes.has('recaps:read')]);
  }
  if (name === "describe_library") {
    if (!readScopes.some(s=>scopes.has(s))) throw new Error("Missing OAuth scope");
    return { collections: libraryResources.filter(r=>canReadResource(r,scopes)).map(r=>({
      collection:r.kind,description:r.description,required_scopes:r.scopes,
      searchable:r.searchable!==false,filters:[...Object.keys(r.parents||{}),...(r.kind === "adapter_record" ? ["binding_id","filters","since","until"] : [])],
    })), existing_readers: ["list_articles","list_tags","list_feeds","list_recaps","list_stories","list_article_chat","list_story_articles","list_story_metrics"],
      pagination:"No date cutoff or total cap. Keep arguments unchanged and follow next_cursor. Counts are live, not a frozen snapshot.",
      fetch:"Follow content_next_offset. JSON content must be concatenated before parsing.",
      retention:"Only records still stored are accessible. Deleted records and replaced smart-sorting clusters cannot be recovered here.",
      excluded:["credentials and credential fingerprints","OAuth/security/admin records","raw profile preferences and arbitrary automation config","transport headers and provider errors","private storage paths or signed download tokens","binary PDF/audio/image downloads"],
      content_safety: MCP_CONTENT_SAFETY };
  }
  if (name === "list_library_records") return listLibraryRecords(userId,scopes,args);
  if (name === "search") return search(userId, scopes, args);
  if (name === "fetch") return fetchItem(userId, scopes, args);
  if(name==='get_recap_status'){scope(scopes,'recaps:read');return readRecapStatus(userId,queryRows);}
  if (name === "get_x_usage") {
    scope(scopes, "articles:read");
    const days = args.days === undefined ? 30 : args.days;
    if (typeof days !== "number" || ![7,30,90].includes(days)) throw new Error("Choose 7, 30 or 90 days");
    return readXUsage(userId, days, args.feed_id === undefined ? undefined : uuid(args.feed_id, "feed_id"), queryRows);
  }
  if (name === "preview_attachment") {
    scope(scopes,"articles:read");
    if(args.revision!==undefined && (typeof args.revision!=="string" || !/^[a-f0-9]{20}$/.test(args.revision))) throw new Error("Invalid text revision");
    return getAttachmentPreview(userId,uuid(args.attachment_id,"attachment_id"),{
      query:args.query===undefined?undefined:text(args.query,"query",500),
      offset:args.offset===undefined?undefined:int(args.offset,0,1_000_000),revision:args.revision as string|undefined,
    },queryOne);
  }
  const required: McpScope = ["list_stories", "list_story_articles", "list_story_metrics"].includes(name) ? "stories:read" : name === "list_recaps" ? "recaps:read" : "articles:read";
  scope(scopes, required);
  const params: unknown[] = [userId];
  let sql: string, key: string;
  let extra: Args = {};
  if (["list_articles", "list_recent_articles", "list_story_articles"].includes(name)) {
    scope(scopes, "articles:read");
    if (args.story_id !== undefined) scope(scopes, "stories:read");
    if (name === "list_story_articles") await owned(userId, "story", args.story_id);
    const filter = await articleWhere(userId, args, params);
    const {rows,...pagination}=await readArticlePage(userId,scopes,name,args,filter,params);
    return {articles:rows.map(article),...pagination,applied_filters:appliedFilters(args),
      date_semantics:"saved_at is ingestion time; tag assignment timestamps are not recorded. Membership is current, not historical."};
  } else if (name === "list_tags") {
    sql = `SELECT t.id,t.name,t.color,t.created_at,count(a.id)::int AS article_count,jsonb_build_array(t.name,t.id) AS _cursor
      FROM tags t LEFT JOIN article_tags at ON at.tag_id=t.id
      LEFT JOIN articles a ON a.id=at.article_id AND a.user_id=$1 WHERE t.user_id=$1 GROUP BY t.id`;
    key = "tags";
  } else if (name === "list_feeds") {
    // Explicit allowlist: never return arbitrary config, API credentials or error strings.
    sql = `SELECT f.id,f.title,f.url,f.category,f.icon,f.feed_type,f.feed_subtype,f.created_at,
      NOT COALESCE(f.exclude_from_all,false) AS show_in_all_articles,
      COALESCE(f.include_in_recaps,true) AS include_in_scheduled_recaps,
      COALESCE(f.recap_signal_only,false) AS high_signal_only,f.recap_prompt AS recap_focus,
      f.recap_priority,f.recap_placement,
      (SELECT COALESCE(jsonb_object_agg(k,v),'{}'::jsonb) FROM jsonb_each(CASE WHEN jsonb_typeof(f.extraction_config)='object' THEN f.extraction_config ELSE '{}'::jsonb END) e(k,v)
        WHERE k = ANY(${bind(params, mcpFeedSettingKeys)}::text[])) AS processing_settings,
      jsonb_build_object('last_success_at',s.last_success_at,'last_attempt_at',s.last_attempt_at,
        'last_error_at',s.last_error_at,'consecutive_errors',s.consecutive_errors) AS sync_status,
      jsonb_build_array(${feedTitleSql},f.id) AS _cursor
      FROM feeds f LEFT JOIN feed_sync_status s ON s.feed_id=f.id WHERE f.user_id=$1`;
    key = "feeds";
    extra.settings_note = "Per-source recap controls are also subject to the user's global recap filters. processing_settings contains stored overrides; omitted fields use application/user defaults.";
  } else if (name === "list_recaps") {
    sql = `SELECT id,digest_type,left(content,1200) AS content,length(content)>1200 AS content_truncated,
      period_start,period_end,article_count,created_at,read_at,is_test,${audioStatusSql},jsonb_build_array(-${epoch("created_at")},id) AS _cursor
      FROM digests WHERE user_id=$1`;
    key = "recaps";
  } else if (name === "list_stories") {
    sql = `SELECT id,name,description,left(summary,2000) AS summary,length(summary)>2000 AS summary_truncated,
      icon,created_at,updated_at,archived,story_type,auto_enrich_schedule,research_config,config_version,
      jsonb_build_array(-${epoch("updated_at")},id) AS _cursor FROM stories WHERE user_id=$1`;
    key = "stories";
  } else if (name === "list_article_notes" || name === "list_article_chat") {
    const target = await owned(userId, "article", args.article_id);
    const targetParam = bind(params, target.id);
    const chat = name === "list_article_chat";
    const message = args.message_id === undefined ? "" : `AND id=${bind(params, uuid(args.message_id, "message_id"))}::uuid`;
    sql = `SELECT id,article_id,${chat ? "article_chat_payload(content)->>'text'" : "content"} AS text,
      ${chat ? "article_chat_payload(content)->>'role'" : "'user'"} AS role,created_at,updated_at,
      jsonb_build_array(${epoch("created_at")},id) AS _cursor FROM article_comments
      WHERE user_id=$1 AND article_id=${targetParam} AND ${chat ? "article_chat_payload(content) IS NOT NULL" : "left(content,11)<>'__ai_chat__'"} ${message}`;
    key = chat ? "messages" : "notes";
    extra.article_id = target.id;
  } else if (name === "list_story_metrics") {
    const story = await owned(userId, "story", args.story_id);
    sql = `SELECT id,story_id,dataset_key,value,recorded_at,source_label,source_url,notes,is_ai_sourced,dimension,created_at,observation_status,jsonb_array_length(revision_history) AS revision,
      jsonb_build_array(-${epoch("recorded_at")},id) AS _cursor FROM story_metric_values
      WHERE user_id=$1 AND story_id=${bind(params, story.id)}${args.dataset_key!==undefined?` AND dataset_key=${bind(params,text(args.dataset_key,'dataset_key',64))}`:''}`;
    key = "metrics";
    if(args.dataset_key!==undefined&&!metricDataset(story.metric_config,args.dataset_key as string))throw new Error('Dataset not found');
    extra = { story_id: story.id, metric_config: story.metric_config,
      note: "dataset_key identifies the chart. Read its unit and definition in metric_config; never aggregate different datasets." };
  } else throw new Error(`Unknown tool: ${name}`);
  const cursorName = name === "list_feeds" ? "list_feeds:display-v2" : name;
  const { rows, ...pagination } = await readPage(userId, scopes, cursorName, args, sql, params);
  const result = rows.map(row => {
    if (key === "feeds") return { ...row, ...mcpFeedDisplay(row), processing_settings: mcpFeedSettings(row.processing_settings,row.feed_type) };
    if (key === "articles") return article(row);
    if (key === "recaps") return { ...row, uri: `goodbrief://recap/${row.id}` };
    if (key === "stories") return { ...row, uri: `goodbrief://story/${row.id}` };
    if (key === "messages" || key === "notes") {
      const parts = chunk(row.text, "text", args, 12000, 20000);
      return { ...row, ...parts, ...(key === "notes" ? { content: parts.text } : {}) };
    }
    if(key==='metrics')return {...row,uri:`goodbrief://story_metric/${row.id}`,...observationEligibility(metricDataset(extra.metric_config as import("./metricDatasets.js").MetricDataset,row.dataset_key),row)};
    return row;
  });
  return { [key]: result, ...pagination, ...extra };
}

async function listLibraryRecords(userId: string, scopes: Set<string>, args: Args) {
  let resource=libraryResource(String(args.collection));
  if (!resource) throw new Error("collection must be a supported library collection");
  requireResourceScope(resource,scopes);
  const params: unknown[]=[userId], where: string[]=[];
  const recordGuards: string[] = [];
  if (resource.kind === "adapter_record" && (args.query !== undefined || args.filters !== undefined)) {
    resource = { ...resource, from: listingRecordParents, guard: `${recordArticleGuard} AND ${latestIssueRecord}` };
  }
  if (args.query !== undefined) {
    if (resource.searchable === false) throw new Error("query is not supported for this collection; use its exact parent/date filters instead");
    params.push(text(args.query,"query",500));
    if (resource.kind === "adapter_record") recordGuards.push(`to_tsvector('simple'::regconfig,${librarySearchExpression(resource)}) @@ websearch_to_tsquery('simple',$2)`);
    else where.push(`id IN (SELECT id FROM (${librarySearchSql(resource,false,"collection")}) matches)`);
  }
  if (args.binding_id !== undefined || args.filters !== undefined || args.until !== undefined) {
    if (resource.kind !== "adapter_record") throw new Error("Adapter record filters require the adapter_record collection");
    if (args.binding_id !== undefined) recordGuards.push("b.id="+bind(params,uuid(args.binding_id,"binding_id"))+"::uuid");
    if (args.filters !== undefined) {
      validateControl(args.filters,array(searchFilterSchema,8));
      if (!args.binding_id && !args.feed_id) throw new Error("Filters require a feed or binding");
    }
  }
  if (resource.kind === "adapter_record" && (args.binding_id || args.feed_id)) {
    const pin = await queryOne<{id:string;definition:Definition;publish_mode:string;compatible:boolean}>(`SELECT v.id,v.definition,
      b.publish_mode,${allFieldsCompatible} AS compatible FROM ${bindingParents}
      WHERE b.user_id=$1 AND ($2::uuid IS NULL OR b.id=$2) AND ($3::uuid IS NULL OR b.feed_id=$3)`,
      [userId,args.binding_id && uuid(args.binding_id,"binding_id"),args.feed_id && uuid(args.feed_id,"feed_id")]);
    if (!pin && args.filters !== undefined) throw new Error("Binding unavailable");
    if (pin) {
      recordGuards.push("v.id="+bind(params,pin.id)+"::uuid");
      if (pin.publish_mode === "item") resource = { ...resource, from: recordParents, guard: recordArticleGuard };
      for (const filter of (args.filters ?? []) as SearchFilter[]) {
        recordGuards.push(recordFilterSql(pin.definition, filter, v => bind(params,v), pin.compatible ? "r.fields" : recordFields));
      }
    }
  }
  for (const key of ["article_id","story_id","feed_id","entry_id"]) if (args[key] !== undefined) {
    if (!resource.parents?.[key]) throw new Error(`${key} is not supported for this collection`);
    where.push(`${key}=${bind(params,uuid(args[key],key))}::uuid`);
  }
  for (const key of ["since","before","until"]) if (args[key] !== undefined) {
    const value=text(args[key],key,40);
    if (!/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error(`${key} must be an ISO-8601 timestamp with timezone`);
    where.push(`occurred_at${key==="since"?">=":"<"}${bind(params,value)}::timestamptz`);
  }
  if(args.since && args.before && Date.parse(String(args.since))>=Date.parse(String(args.before))) throw new Error("before must be later than since");
  const newsletterPayload = resource.kind === "newsletter";
  const {rows,...pagination}=await readPage(userId,scopes,"list_library_records",args,
    `SELECT id,title,occurred_at,article_id,story_id,feed_id,entry_id,
      ${newsletterPayload ? "payload" : "left(payload::text,600) AS preview,length(payload::text)>600 AS preview_truncated"},
      jsonb_build_array(-${epoch("occurred_at")},id) AS _cursor
      FROM (${libraryResourceSql(resource)} ${recordGuards.map(p=>"AND "+p).join(" ")}) owned ${where.length?`WHERE ${where.join(" AND ")}`:""}`,params,25,resource.kind === "adapter_record" ? "occurred_at DESC,id" : "_cursor");
  const records = await Promise.all(rows.map(async (row) => {
    const uri = `goodbrief://${resource.kind}/${row.id}`;
    if (!newsletterPayload) return { ...row, uri };
    const { payload, ...rest } = row;
    const sanitized = JSON.stringify(await sanitizeNewsletterPayload(payload));
    return { ...rest, preview: sanitized.slice(0, 600), preview_truncated: sanitized.length > 600, uri };
  }));
  return {collection:resource.kind,records,
    ...pagination,applied_filters:Object.fromEntries(Object.entries(args).filter(([key])=>!["cursor","limit"].includes(key))),
    content_note:"Previews only. Fetch each URI and follow content_next_offset to retrieve the complete allowlisted record as JSON text."};
}

async function fetchItem(userId: string, scopes: Set<string>, args: Args) {
  const parsed = parseGoodBriefUri(args.uri);
  if (!parsed) throw new Error("Invalid GoodBrief URI");
  if (args.include_transcript !== undefined && typeof args.include_transcript !== "boolean") throw new Error("include_transcript must be a boolean");
  const resource=libraryResource(parsed.kind);
  if (resource) {
    requireResourceScope(resource,scopes);
    if (args.include_transcript || args.transcript_offset !== undefined || args.transcript_limit !== undefined) throw new Error("transcript options must be used with article URIs; transcript resources already contain all stored fields");
    const row=await queryOne(`SELECT * FROM (${libraryResourceSql(resource)}) owned WHERE id=$2`,[userId,parsed.id]);
    if (!row) throw new Error("Resource not found");
    const payload = resource.kind === "newsletter" ? await sanitizeNewsletterPayload(row.payload) : row.payload;
    return {id:row.id,title:row.title,uri:args.uri,collection:resource.kind,occurred_at:row.occurred_at,
      ...(resource.kind==="article_attachment"?{preview_url:attachmentUrl(row.payload.article_id,row.id)}:{}),
      content_format:"json",...chunk(JSON.stringify(payload),"content",args)};
  }
  scope(scopes, parsed.kind === "article" ? "articles:read" : parsed.kind === "recap" ? "recaps:read" : "stories:read");
  if (args.include_transcript) scope(scopes, "transcripts:read");
  if (parsed.kind === "article") {
    const row = await queryOne(`SELECT ${articleFields},a.content,a.ai_summary,a.image_url
      FROM articles a JOIN feeds f ON f.id=a.feed_id AND f.user_id=a.user_id
      WHERE a.id=$1 AND a.user_id=$2`, [parsed.id, userId]);
    if (!row) throw new Error("Article not found");
    const result: Record<string, unknown> = { ...article(row), ...chunk(row.content, "content", args) };
    result.attachments=(await queryRows(`SELECT x.id,x.file_name,x.mime_type,x.size_bytes,x.indexing_status,x.ocr_status,x.ocr_state->>'model' AS ocr_model FROM article_attachments x
      WHERE x.article_id=$1 AND x.user_id=$2 ORDER BY x.created_at,x.id`,[parsed.id,userId]))
      .map(x=>({...x,uri:`goodbrief://article_attachment/${x.id}`,preview_url:attachmentUrl(parsed.id,x.id)}));
    if (args.include_transcript) {
      const transcript = await queryOne(`SELECT transcript_text,duration_seconds,stt_provider,stt_model FROM podcast_transcripts
        WHERE article_id=$1 AND user_id=$2 AND status='complete'`, [parsed.id, userId]);
      result.transcript_available = !!transcript;
      if (transcript) Object.assign(result, chunk(transcript.transcript_text, "transcript", args, 12000, 20000), {
        transcript_duration_seconds: transcript.duration_seconds, transcript_provider: transcript.stt_provider, transcript_model: transcript.stt_model,
      });
    }
    return result;
  }
  if (parsed.kind === "recap") {
    const row = await queryOne("SELECT id,digest_type,content,period_start,period_end,article_count,created_at,read_at,is_test FROM digests WHERE id=$1 AND user_id=$2", [parsed.id, userId]);
    if (!row) throw new Error("Recap not found");
    return { ...row, ...chunk(row.content, "content", args), uri: args.uri };
  }
  const row = await queryOne("SELECT id,name,description,summary,icon,created_at,updated_at,metric_config,research_config,research_state,config_version,auto_enrich_schedule,archived FROM stories WHERE id=$1 AND user_id=$2", [parsed.id, userId]);
  if (!row) throw new Error("Story not found");
  const result: Record<string, unknown> = { ...row, uri: args.uri };
  if (scopes.has("articles:read")) {
    const links = await executeReadTool(userId, scopes, "list_story_articles", { story_id: parsed.id, limit: 100 });
    result.linked_articles = links.articles;
    result.linked_articles_pagination = { total_count: links.total_count, has_more: links.has_more, next_cursor: links.next_cursor,
      tool: "list_story_articles", arguments: { story_id: parsed.id, limit: 100 } };
  }
  return result;
}

async function search(userId: string, scopes: Set<string>, args: Args) {
  const q = text(args.query, "query", 500);
  const hasFilters = Object.keys(articleFilters).some(k => args[k] !== undefined);
  const types = args.types ?? (hasFilters ? ["article"] : searchKinds);
  if (!Array.isArray(types) || !types.length || types.length > searchKinds.length || new Set(types).size !== types.length || types.some(t => !searchKinds.includes(t))) throw new Error("types must be a non-empty list of distinct supported search types");
  if (hasFilters && types.some(t => t !== "article")) throw new Error("types must contain only article when using article filters");
  const allowed=(type:string) => {
    const resource=libraryResource(type);
    return resource ? canReadResource(resource,scopes) : scopes.has(type==="article"?"articles:read":type==="recap"?"recaps:read":"stories:read");
  };
  if (args.types !== undefined || hasFilters) for (const type of types) {
    const resource=libraryResource(type);
    if(resource) requireResourceScope(resource,scopes);
    else scope(scopes,type==="article"?"articles:read":type==="recap"?"recaps:read":"stories:read");
  }
  if (args.story_id !== undefined) scope(scopes, "stories:read");
  if (args.sort !== undefined && !["relevance", "newest"].includes(String(args.sort))) throw new Error("sort must be relevance or newest");
  const params: unknown[] = [userId, q];
  const unions: string[] = [];
  const countUnions: string[] = [];
  const newest = args.sort !== "relevance";
  const limit = int(args.limit,20,100,1);
  const position = newest ? cursorState(userId,scopes,"search:newest-v1",args) : null;
  const after = position?.after;
  if(after && (after.length!==3 || (after[0]!==null && (typeof after[0]!=="string" || !Number.isFinite(Date.parse(after[0])))) || (typeof after[1]!=="string" || !searchKinds.includes(after[1])))) throw new Error("cursor must contain a valid search position");
  if(after) uuid(after[2],"cursor ID");
  const afterDate = newest ? bind(params,after?.[0]??null) : "";
  const afterType = newest ? bind(params,after?.[1]??null) : "";
  const afterId = newest ? bind(params,after?.[2]??null) : "";
  const tie = `(type>${afterType}::text OR (type=${afterType}::text AND native_id<${afterId}::uuid))`;
  const seek = !after ? "true" : after[0]===null ? `sort_date IS NULL AND ${tie}`
    : `(sort_date<${afterDate}::timestamptz OR sort_date IS NULL OR (sort_date=${afterDate}::timestamptz AND ${tie}))`;
  // Apply the native date/UUID seek and LIMIT to EACH match stream before any
  // payload, tags or snippets are loaded. The global top K is always contained
  // in the union of each stream's top K, including overlapping article streams.
  const pageBranch = (sql:string, pageSize=limit+1, count=true) => {
    if(!newest) return sql;
    if(args.include_total && count) countUnions.push(`SELECT type,id FROM (${sql}) count_matches`);
    return `SELECT * FROM (${sql}) matched WHERE ${seek} ORDER BY sort_date DESC NULLS LAST,native_id DESC LIMIT ${pageSize}`;
  };
  if (types.includes("article") && scopes.has("articles:read")) {
    const filter = await articleWhere(userId, args, params);
    filter.where += " AND a.content_source IS DISTINCT FROM 'adapter_record'";
    if(newest) {
      const matches = [`a.id IN (SELECT c.article_id FROM article_comments c WHERE c.user_id=$1 AND to_tsvector('english',coalesce(article_chat_payload(c.content)->>'text','')) @@ websearch_to_tsquery('english',$2))`,
        `a.id IN (SELECT x.article_id FROM article_attachments x WHERE x.user_id=$1 AND x.search_vec @@ websearch_to_tsquery('english',$2))`];
      if(scopes.has("transcripts:read")) matches.push(`a.id IN (SELECT pt.article_id FROM podcast_transcripts pt WHERE pt.user_id=$1 AND pt.search_vec @@ websearch_to_tsquery('english',$2))`);
      const streams = matches.map(match=>pageBranch(`SELECT 'article'::text AS type,a.id::text,NULL::text AS title,NULL::jsonb AS data,
        0::float8 AS rank,${epoch(filter.date)} AS date,${filter.date} AS sort_date,a.id AS native_id
        FROM articles a JOIN feeds f ON f.id=a.feed_id WHERE ${filter.where} AND ${match}`));
      const direct = (extra="") => `SELECT 'article'::text AS type,a.id::text,NULL::text AS title,NULL::jsonb AS data,
        0::float8 AS rank,${epoch(filter.date)} AS date,${filter.date} AS sort_date,a.id AS native_id ${extra}
        FROM articles a JOIN feeds f ON f.id=a.feed_id WHERE ${filter.where}`;
      const fullText=direct()+" AND a.search_vec @@ websearch_to_tsquery('english',$2)";
      if(args.include_total) countUnions.push(`SELECT type,id FROM (${fullText}) count_matches`);
      // A rare lexeme is usually estimated at 0.5% selectivity. With ORDER/LIMIT
      // PostgreSQL can consequently choose an unbounded chronological scan and
      // read every old/toasted article. Probe a bounded chronological page first:
      // broad terms finish cheaply; sparse terms fall back to the GIN candidate
      // path, fenced from that ordering choice. No date/history cutoff: either
      // we proved the page complete, or search the entire filtered library.
      const probeSize=Math.max(256,(limit+1)*8);
      const recent=pageBranch(direct(",a.search_vec"),probeSize,false);
      const fallback=pageBranch(`WITH full_matches AS MATERIALIZED (
        SELECT * FROM (${fullText}) eligible WHERE ${seek}
        AND (SELECT count(*) FROM recent_hits)<${limit+1}
        AND (SELECT count(*) FROM recent)=${probeSize}) SELECT * FROM full_matches`,limit+1,false);
      streams.unshift(`WITH recent AS MATERIALIZED (${recent}),recent_hits AS MATERIALIZED (
        SELECT type,id,title,data,rank,date,sort_date,native_id FROM recent
        WHERE search_vec @@ websearch_to_tsquery('english',$2)
        ORDER BY sort_date DESC NULLS LAST,native_id DESC LIMIT ${limit+1})
        SELECT * FROM recent_hits UNION ALL (${fallback})`);
      unions.push(`SELECT DISTINCT * FROM (${streams.map(s=>`(${s})`).join(" UNION ALL ")}) article_streams`);
    } else unions.push(`(${rankedArticleCandidatesSql(scopes.has("transcripts:read"))}
      SELECT 'article'::text AS type,a.id::text,NULL::text AS title,NULL::jsonb AS data,
      ranked.rank::float8 AS rank,${epoch(filter.date)} AS date
      FROM ranked JOIN articles a ON a.id=ranked.id JOIN feeds f ON f.id=a.feed_id
      WHERE ${filter.where})`);
  }
  if (types.includes("recap") && scopes.has("recaps:read")) unions.push(pageBranch(`SELECT 'recap'::text AS type,d.id::text,
    COALESCE(d.digest_type,'recap')||' recap' AS title,
    jsonb_build_object('digest_type',d.digest_type,'period_start',d.period_start,'period_end',d.period_end,'created_at',d.created_at,'is_test',d.is_test) AS data,
    0::float8 AS rank,${epoch("d.created_at")} AS date ${newest?",d.created_at AS sort_date,d.id AS native_id":""} FROM digests d
    WHERE d.user_id=$1 AND to_tsvector('simple'::regconfig,${recapSearchExpression}) @@ websearch_to_tsquery('simple',$2)`));
  if (types.includes("story") && scopes.has("stories:read")) unions.push(pageBranch(`SELECT 'story'::text AS type,s.id::text,s.name AS title,
    jsonb_build_object('name',s.name,'updated_at',s.updated_at) AS data,
    0::float8 AS rank,${epoch("s.updated_at")} AS date ${newest?",s.updated_at AS sort_date,s.id AS native_id":""} FROM stories s
    WHERE s.user_id=$1 AND to_tsvector('simple'::regconfig,${storySearchExpression}) @@ websearch_to_tsquery('simple',$2)`));
  for (const resource of libraryResources) if (resource.searchable !== false && types.includes(resource.kind) && canReadResource(resource,scopes)) unions.push(pageBranch(librarySearchSql(resource,newest)));
  if (!unions.length) throw new Error("Missing OAuth scope: articles:read, recaps:read or stories:read");
  const order = args.sort === "newest" ? "-date,type,id" : "CASE type WHEN 'article' THEN 0 WHEN 'recap' THEN 1 ELSE 2 END,-rank,-date,type,id";
  let page;
  if(newest) {
    const raw = await queryRows(`WITH cursor_types AS (SELECT ${afterDate}::timestamptz,${afterType}::text,${afterId}::uuid)
      SELECT *,jsonb_build_array(to_char(sort_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),type,id) AS _cursor
      FROM (${unions.map(s=>`(${s})`).join(" UNION ALL ")}) results
      ORDER BY sort_date DESC NULLS LAST,type,native_id DESC LIMIT ${limit+1}`,params);
    // Exact counts remain explicit. Use the unbounded, projection-free match
    // path for counting, not the limited streams (which would undercount).
    const count = args.include_total ? await queryOne(`WITH cursor_types AS (SELECT ${afterDate}::timestamptz,${afterType}::text,${afterId}::uuid)
      SELECT count(*)::int AS total_count FROM (${countUnions.join(" UNION ")}) all_matches`,params) : null;
    page = pageResult(raw,limit,position!.fingerprint,count ? Number(count.total_count) : !after && raw.length<=limit?raw.length:null);
  } else page = await readPage(userId, scopes, "search", args,
    `SELECT *,jsonb_build_array(${order}) AS _cursor FROM (${unions.join(" UNION ALL ")}) results`, params, 20);
  const {rows,...pagination}=page;
  const articleIds = rows.filter(r => r.type === "article").map(r => r.id);
  const articleData = articleIds.length ? await queryRows(`SELECT ${articleFields} FROM articles a JOIN feeds f ON f.id=a.feed_id AND f.user_id=$1 WHERE a.user_id=$1 AND a.id=ANY($2::uuid[])`,[userId,articleIds]) : [];
  const evidence = articleIds.length ? await queryRows(buildSearchMatchesSql(scopes.has("transcripts:read")), [userId, q, articleIds]) : [];
  const libraryEvidence=new Map<string,string>();
  for(const [kind,from,expression] of [["recap","digests d",recapSearchExpression],["story","stories s",storySearchExpression]]) {
    const ids=rows.filter(r=>r.type===kind).map(r=>r.id);
    if(!ids.length) continue;
    const alias=kind==="recap"?"d":"s";
    for(const match of await queryRows(`SELECT ${alias}.id,ts_headline('simple',${expression},websearch_to_tsquery('simple',$2),
      'StartSel=<mark>, StopSel=</mark>, MaxFragments=2, MaxWords=30, MinWords=12') AS headline
      FROM ${from} WHERE ${alias}.user_id=$1 AND ${alias}.id=ANY($3::uuid[])`,[userId,q,ids])) {
      libraryEvidence.set(kind+":"+match.id,headlineParts(match.headline).map(p=>p.text).join(""));
    }
  }
  for(const resource of libraryResources) {
    const ids=rows.filter(r=>r.type===resource.kind).map(r=>r.id);
    if(!ids.length || resource.searchable===false) continue;
    for(const match of await queryRows(libraryEvidenceSql(resource),[userId,q,ids])) {
      libraryEvidence.set(resource.kind+":"+match.id,headlineParts(match.headline).map(p=>p.text).join(""));
    }
  }
  return { query: q, results: rows.map(row => {
    const data = row.type === "article" ? articleData.find(a=>a.id===row.id) : row.data;
    const matches = evidence.filter(e => e.article_id === row.id && (e.kind !== "transcript" || scopes.has("transcripts:read"))).map(e => ({
      kind: e.kind, text: headlineParts(e.headline).map(p => p.text).join(""), message_id: e.message_id, role: e.role,
      ...(e.attachment_id?{attachment_id:e.attachment_id,attachment_name:e.attachment_name}:{}),
      ...attachmentEvidence(e,q),
    }));
    return { ...data, id: row.id, type: row.type, title: data?.title ?? row.title, uri: `goodbrief://${row.type}/${row.id}`,
      ...(libraryEvidence.has(row.type+":"+row.id)?{snippet:libraryEvidence.get(row.type+":"+row.id)}:{}),
      ...(row.type === "article" ? { tags: data?.tags || [], search_matches: matches,
        snippet: matches[0]?.text || data?.excerpt || "" } : {}) };
  }), ...pagination, applied_filters: { ...appliedFilters(args), types: types.filter(allowed), sort: args.sort || "newest" } };
}
import { listStoryRuns } from './storyService.js';
