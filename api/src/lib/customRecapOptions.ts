export const CUSTOM_RECAP_SOURCE_TYPES = ["rss", "newsletter", "youtube", "podcast", "x", "agent_news", "publication", "crawler", "polymarket", "story", "bookmarks", "notes"] as const;
export type CustomRecapOptions = { lookbackHours?: number; sourceTypes?: string[] };
export function customRecapWindow(start: Date, end: Date) {
  return `${(end.getTime()-start.getTime())/3600000} hours (${start.toISOString()} to ${end.toISOString()})`;
}
export function parseCustomRecapOptions(body: Record<string, unknown>, custom: boolean): CustomRecapOptions {
  const options: CustomRecapOptions = {};
  if (body.lookbackHours === undefined && body.sourceTypes === undefined) return options;
  if (!custom) throw new Error("Lookback and source types are only available for a custom recap.");
  if (body.lookbackHours !== undefined) {
    if (typeof body.lookbackHours !== "number" || !Number.isInteger(body.lookbackHours) || body.lookbackHours < 1 || body.lookbackHours > 720) throw new Error("Choose a lookback between 1 and 720 hours (30 days).");
    options.lookbackHours = body.lookbackHours;
  }
  if (body.sourceTypes !== undefined) {
    if (!Array.isArray(body.sourceTypes) || body.sourceTypes.length < 1 || body.sourceTypes.length > CUSTOM_RECAP_SOURCE_TYPES.length || body.sourceTypes.some(t => typeof t !== "string" || !(CUSTOM_RECAP_SOURCE_TYPES as readonly string[]).includes(t))) throw new Error("Choose at least one supported source type.");
    options.sourceTypes = [...new Set(body.sourceTypes as string[])];
  }
  return options;
}
export function recapSourceType(article: { feed_type?: string; feed_url?: string }) {
  return article.feed_url?.startsWith("bookmarks://") ? "bookmarks" : article.feed_type || "rss";
}
export function customRecapTypeDefaults(saved: Record<string, unknown>, types?: readonly string[]) {
  if (!types) return saved;
  // Explicit per-run types override type defaults, NEVER per-feed exclusions,
  // completed-summary requirements, focus prompts or high-signal safeguards.
  return { ...saved, include_rss: true, include_newsletters: true, include_youtube: true, include_podcasts: true,
    include_publications: true, include_crawlers: true, include_polymarket: true, include_bookmarks: true,
    include_notes: true, include_x: "all", include_stories: true, include_agent_news: true };
}
