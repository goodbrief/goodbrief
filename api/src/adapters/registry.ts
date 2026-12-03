import { adapters } from "./registered.js";

export const newsletters = adapters.flatMap(a => a.newsletter ? [a.newsletter] : []);
export const newsletterFor = (subtype?: string) => newsletters.find(n => n.subtype === subtype);
export const crawlerFor = (url: string) => adapters.find(a => a.crawler?.matches(url))?.crawler;
export const adapterPrompts = Object.assign({}, ...adapters.map(a => a.prompts)) as Record<string, string>;
export const adapterLibrary = adapters.flatMap(a => a.library ?? []);

// These fixed predicates also work inside the indexed search CTEs. Only validated
// registration literals enter SQL. A NULL subtype is an ordinary feed.
export const articleFeedPredicate = newsletters.map(({ subtype }) => {
  if (!/^[a-z][a-z0-9_]*$/.test(subtype)) throw new Error("Invalid adapter subtype");
  return `f.feed_subtype IS DISTINCT FROM '${subtype}'`;
}).join(" AND ") || "TRUE";

export function crawlerUsesFirecrawl(config: Record<string, unknown>, feedType: string, url: string): boolean {
  if (feedType === "crawler" && crawlerFor(url)) return false;
  return config.fetch_via === "firecrawl" || config.fetch_via_firecrawl === true
    || (feedType === "crawler" && config.fetch_via !== "brightdata");
}

export const defaultTickers = adapters.flatMap(a => a.tickers ?? []);
export const adapterRecaps = adapters.flatMap(a => a.recap ? [a.recap] : []);
export const recapRules = adapters.flatMap(a => a.recapRules ?? []);

const suppliedPhotoSources = adapters.flatMap(a => a.suppliedPhotos ? [a.suppliedPhotos] : []);
export const suppliedPhotosFor = (section?: string) => suppliedPhotoSources.find(s => s.section === section);
