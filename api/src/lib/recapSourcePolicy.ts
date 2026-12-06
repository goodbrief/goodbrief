import type {RecapArticle} from "./recapCandidates.js";
import type {RecapSourceFilters} from "./userPreferences.js";
import {customRecapTypeDefaults, recapSourceType} from "./customRecapOptions.js";
import {matchesBinding} from "../recapModules/compose.js";
import type {ModuleInput} from "../recapModules/types.js";

export function hasCompletedEpisodeSummary(article: RecapArticle): boolean {
  if (article.feed_type === "youtube") return !!article.ai_summary;
  if (article.feed_type === "podcast") {
    return !!article.ai_summary && article.podcast_transcript_status === "complete";
  }
  return false;
}

export function buildRecapSourcePredicate(sourceFilters: RecapSourceFilters = {}, sourceTypes?: string[], modules: ModuleInput[] = []): (article: RecapArticle) => boolean {
  const boundModules = modules.filter(m => m.enabled !== false && m.inputs?.include_bound_feed_types && m.inputs.sources.feed_ids?.length);
  sourceFilters = customRecapTypeDefaults(sourceFilters, sourceTypes);
  const includeRss = sourceFilters.include_rss ?? true;
  const includeNewsletters = sourceFilters.include_newsletters ?? true;
  const includeYoutube = sourceFilters.include_youtube ?? true;
  const includePodcasts = sourceFilters.include_podcasts ?? true;
  const includePublications = sourceFilters.include_publications ?? true;
  const includeUnprocessedYoutube = sourceFilters.include_unprocessed_youtube ?? false;
  const includeUnprocessedPodcasts = sourceFilters.include_unprocessed_podcasts ?? false;
  const includeCrawlers = sourceFilters.include_crawlers ?? true;
  const includePolymarket = sourceFilters.include_polymarket ?? true;
  const includeBookmarks = sourceFilters.include_bookmarks ?? false;
  const includeNotes = sourceFilters.include_notes ?? false;
  const includeX: "all" | "custom" | "none" = sourceFilters.include_x ?? "all";
  const selectedXFeedIds = new Set<string>(
    Array.isArray(sourceFilters.x_recap_feed_ids) ? sourceFilters.x_recap_feed_ids : [],
  );

  return (article: RecapArticle): boolean => {
    if (sourceTypes && !sourceTypes.includes(recapSourceType(article))) return false;
    // Recap participation is independent from All Articles visibility.
    if (article.include_in_recaps === false) return false;
    if (article.feed_type === "story") return sourceFilters.include_stories ?? true;
    if (boundModules.some(module => matchesBinding(module, article))) return true;
    if (article.feed_type === "notes") return includeNotes;
    if (article.feed_url?.startsWith("bookmarks://")) return includeBookmarks;
    if (article.feed_type === "youtube") {
      return includeYoutube && (hasCompletedEpisodeSummary(article) || includeUnprocessedYoutube);
    }
    if (article.feed_type === "podcast") {
      return includePodcasts && (hasCompletedEpisodeSummary(article) || includeUnprocessedPodcasts);
    }
    if (article.feed_type === "agent_news") return sourceFilters.include_agent_news ?? true;
    if (article.feed_type === "publication") return includePublications && !!article.ai_summary;
    if (article.feed_type === "crawler") return includeCrawlers;
    if (article.feed_type === "polymarket") return includePolymarket;
    if (article.feed_type === "x") {
      if (includeX === "none") return false;
      if (includeX === "custom") return selectedXFeedIds.has(article.feed_id);
      return true;
    }
    if (article.feed_type === "newsletter") return includeNewsletters;
    return includeRss;
  };
}
