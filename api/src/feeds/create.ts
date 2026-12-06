import { transaction } from "../adapterEngine/persistence.js";
import { AuthoringError } from "../adapterEngine/authoring/mcp.js";
import { sourceInput } from "../adapterEngine/classifieds/input.js";
import { queryOne } from "../lib/db.js";
import { agentNewsUrl } from "../lib/agentNews.js";
import { randomUUID } from 'node:crypto';
import { validateFeedRecapPolicy } from "../lib/feedRecapPolicy.js";
import { isYcLaunchesUrl } from "../lib/ycLaunches.js";
import { isSrfBilderFeedUrl, SRF_BILDER_SUBTYPE, withSrfBilderConfig } from "../lib/srfBilder.js";
import { hydrationPolicyConfig, resolveFeedHydrationPolicy } from "../lib/feedHydrationPolicy.js";
import { BrightDataKeyRequiredError, resolveUserBrightDataCredential } from "../lib/brightdata.js";
import { FirecrawlKeyRequiredError, resolveUserFirecrawlKey } from "../lib/firecrawl.js";
import { newsletterFor, crawlerUsesFirecrawl as configUsesFirecrawl } from "../adapters/registry.js";
import { resolvePublicationAdapter, validatePublicationFeedConfig } from "../lib/publicationSources.js";
import { XKeyRequiredError, resolveUserXBearerToken } from "../lib/xCredentials.js";
import { normalizeYouTubeUrl } from "../lib/youtubeSource.js";
import { DEFAULT_X_NEWS_POLLING, validateXConfig } from "../lib/xPolicy.js";

// JSONB-safe parameter encoding — same convention as the db.ts proxy.
export function toPgValue(val: unknown): unknown {
  return typeof val === "object" && val !== null ? JSON.stringify(val) : val;
}

// Insert allowlist. Covers every shim insert call site (addFeed, addTickerFeed,
// addNewsletterFeed, notesApi getOrCreateNotesFeed, AddXAccount, AddXNewsSearch,
// AddYouTubeChannel, AddCrawlerDialog, BookmarkImporter, QuickAddUrl).
const FEED_INSERT_COLUMNS = [
  "title", "url", "category", "icon", "feed_type", "feed_subtype",
  "exclude_from_all", "include_in_recaps",
  "recap_signal_only", "recap_prompt", "recap_priority", "recap_placement", "extraction_config",
] as const;

const FEED_RECAP_PROMPT_MAX_LENGTH = 4000;

export function validateAndNormalizeRecapPrompt(body: Record<string, unknown>): string | null {
  const policyError = validateFeedRecapPolicy(body);
  if (policyError) return policyError;
  if (body.recap_prompt === undefined) return null;
  if (body.recap_prompt !== null && typeof body.recap_prompt !== "string") {
    return "recap_prompt must be a string or null";
  }
  if (typeof body.recap_prompt === "string") {
    const normalized = body.recap_prompt.trim();
    if (normalized.length > FEED_RECAP_PROMPT_MAX_LENGTH) {
      return `recap_prompt must be at most ${FEED_RECAP_PROMPT_MAX_LENGTH} characters`;
    }
    body.recap_prompt = normalized || null;
  }
  return null;
}

export function configUsesBrightData(config: Record<string, unknown>): boolean {
  return config.fetch_via === "brightdata"
    || (config.fetch_article_images === true && config.image_fetch_via !== "direct");
}

export class FeedCreateError extends Error {}

// Both creation surfaces use the feed insert allowlist and provider checks.
interface FeedInput extends Record<string, unknown> {
  feed_type?: string; feed_subtype?: string; extraction_config?: Record<string, unknown>;
  url?: string; title?: string;
}
export async function createFeed(userId: string, input: FeedInput) {
  const body = { ...input };
  const classifieds = body.feed_subtype === "classifieds";
  if (classifieds) {
    const kind = body.feed_type === "newsletter" ? "email" : body.feed_type === "crawler" ? "crawl" : null;
    const source = await sourceInput({ title: body.title, kind,
      ...(body.category === undefined ? {} : { category: body.category }),
      ...(body.url === undefined ? {} : { url: body.url }) });
    body.title = source.title;
    body.exclude_from_all = true;
    body.include_in_recaps = false;
  }
  if (body?.feed_type === "agent_news") body.url = agentNewsUrl();
  let newsletterAddress: string | undefined;
  if (body?.feed_type === "newsletter") {
    const profile = await queryOne("SELECT preferences FROM profiles WHERE user_id = $1", [userId]);
    const cfg = profile?.preferences?.newsletter_config;
    const domain=cfg?.inbound_email_domain&&cfg?.resend_api_key?cfg.inbound_email_domain:
      process.env.INBOUND_EMAIL_DOMAIN||process.env.DEFAULT_NEWSLETTER_DOMAIN||'mail.goodbrief.co';
    const slug = randomUUID();
    newsletterAddress = `newsletter-${slug}@${domain.toLowerCase()}`;
    if (!body.url) {
      body.url = `newsletter://${slug}`;
      body.icon = newsletterFor(body.feed_subtype)?.icon ?? "📧";
      body.exclude_from_all = !!body.feed_subtype;
      body.include_in_recaps = !body.feed_subtype;
    }
  }
  if (typeof body?.title !== "string" || !body.title.trim() ||
      typeof body?.url !== "string" || !body.url.trim()) {
    throw new FeedCreateError("title and url are required");
  }
  if (!classifieds && isYcLaunchesUrl(body.url)) {
    body.feed_type = "rss";
    body.feed_subtype = "yc_launches";
  }
  if (body.feed_subtype === SRF_BILDER_SUBTYPE) {
    if (!isSrfBilderFeedUrl(body.url)) {
      throw new FeedCreateError("The SRF Bilder der Woche preset requires the supported SRF feed URL");
    }
    body.feed_type = "rss";
    body.extraction_config = withSrfBilderConfig(body.extraction_config);
    if (body.exclude_from_all === undefined) body.exclude_from_all = true;
    if (body.include_in_recaps === undefined) body.include_in_recaps = true;
  }
  const effectiveFeedType = body.feed_type ?? "rss";
  if (effectiveFeedType === "youtube") {
    try {
      const original = body.url;
      body.url = normalizeYouTubeUrl(original);
      if (body.title === original) body.title = body.url.slice("youtube://".length);
    } catch (error: unknown) { throw new FeedCreateError((error as Error).message); }
  }
  const suppliedConfig = body.extraction_config && typeof body.extraction_config === "object"
    ? body.extraction_config
    : {};
  if (effectiveFeedType === "x") {
    const error = validateXConfig(suppliedConfig);
    if (error) throw new FeedCreateError(error);
    body.extraction_config = { ...(body.feed_subtype === "news" ? { x_polling: DEFAULT_X_NEWS_POLLING } : {}), ...suppliedConfig };
  }
  if (effectiveFeedType === "rss" && body.feed_subtype !== "yc_launches" && suppliedConfig.hydrate_content === undefined) {
    const urlPolicy = resolveFeedHydrationPolicy({ feedUrl: body.url });
    if (!urlPolicy.hydrateContent) {
      body.extraction_config = { ...suppliedConfig, ...hydrationPolicyConfig(urlPolicy) };
    }
  }
  if (effectiveFeedType === "publication") {
    try {
      const adapter = resolvePublicationAdapter(body.url, suppliedConfig.publication_adapter);
      if (!adapter.discoverable) throw new FeedCreateError("Manual publication collections are created through PDF upload");
      body.extraction_config = { ...suppliedConfig, publication_adapter: adapter.id };
      const configError = validatePublicationFeedConfig(body.url, body.extraction_config);
      if (configError) throw new FeedCreateError(configError);
    } catch (err: unknown) {
      throw new FeedCreateError((err as Error)?.message || "Unsupported publication adapter");
    }
  }
  if (configUsesBrightData((body.extraction_config || {}) as Record<string, unknown>)) {
    try {
      await resolveUserBrightDataCredential(userId);
    } catch (err: unknown) {
      if (classifieds && !(err instanceof BrightDataKeyRequiredError)) throw err;
      throw new FeedCreateError((err as Error)?.message || "Your Bright Data key is required");
    }
  }
  if (configUsesFirecrawl((body.extraction_config || {}) as Record<string, unknown>, effectiveFeedType, body.url || "")) {
    try {
      await resolveUserFirecrawlKey(userId, "feed-create");
    } catch (err: unknown) {
      if (classifieds && !(err instanceof FirecrawlKeyRequiredError)) throw err;
      throw new FeedCreateError((err as Error)?.message || "Your Firecrawl key is required");
    }
  }
  if (effectiveFeedType === "x") {
    try {
      await resolveUserXBearerToken(userId);
    } catch (err: unknown) {
      throw new FeedCreateError(err instanceof XKeyRequiredError ? (err as Error).message : "Your X Bearer Token is required");
    }
  }
  const promptError = validateAndNormalizeRecapPrompt(body);
  if (promptError) throw new FeedCreateError(promptError);

  const cols: string[] = ["user_id"];
  const values: unknown[] = [userId];
  if (effectiveFeedType === "newsletter" && newsletterAddress) {
    cols.push("newsletter_address");
    values.push(newsletterAddress);
  }
  for (const col of FEED_INSERT_COLUMNS) {
    if (body[col] === undefined) continue;
    cols.push(col);
    values.push(toPgValue(body[col]));
  }

  const placeholders = cols.map((_, i) => `$${i + 1}`);
  const sql = `INSERT INTO feeds (${cols.join(", ")}) VALUES (${placeholders.join(", ")}) RETURNING *`;
  if (!classifieds) return queryOne(sql, values);
  return transaction(async client => {
    // Serialize the count and insert for concurrent creates on either surface.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["classifieds:" + userId]);
    const { rows: [cap] } = await client.query(
      "SELECT count(*) AS count FROM feeds WHERE user_id=$1 AND feed_subtype='classifieds'", [userId]);
    if (Number(cap.count) >= 25) throw new AuthoringError(409, "Limit of 25 classifieds sources per owner");
    return (await client.query(sql, values)).rows[0];
  });
}
