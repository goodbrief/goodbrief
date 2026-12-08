import { decodeEntities, safeDate, stripCdata, stripHtml } from "./xml.js";
import { safeExternalUrl } from "./html.js";

export const SWISSQUOTE_MAGAZINE_ARCHIVE =
  "https://www.swissquote.com/en-ch/private/inspire/swissquote-magazine/previous-issues";

export const SWISSQUOTE_PUBLICATION_PROMPT = `This is Swissquote Magazine. Preserve its recurring editorial architecture explicitly:
- opening Editorial and Scans/economic survey, with all printed figures and rankings;
- The Crypto Gazette and other recurring market columns;
- Return on Investment and Portrait/interview company features;
- the cover DOSSIER as multiple distinct articles, including its overview, interviews, infographic(s), and selected-company pages;
- every highlighted company and ticker, with the magazine's case and stated risks;
- AI/Energy/technology features, Swiss startups to watch, Swissquote/Yuh pages, mobility, brand story, travel, boutique, and lab sections when present.
Do not force a missing recurring section into an issue. Follow the actual table of contents and cite printed page numbers.`;

export interface PublicationCandidate {
  title: string;
  pdfUrl: string;
  publishedAt: string;
  issueNumber?: string | null;
  coverImageUrl?: string | null;
  description?: string;
}

export interface ExistingPublicationIssue {
  sourceUrl: string;
  publishedAt: string | Date;
}

// Bound each discovery pass even if a publisher replaces or reorders its
// archive. Repeated passes still catch up chronologically without turning an
// archive-layout change into an unbounded AI-processing queue.
export const MAX_NEW_PUBLICATION_ISSUES_PER_SYNC = 10;

export function shouldThrottlePublicationSync(
  minHours: number,
  lastSuccessAt: string | Date | null | undefined,
  now = new Date(),
): boolean {
  if (!Number.isFinite(minHours) || minHours <= 0 || !lastSuccessAt) return false;
  const elapsedMs = now.getTime() - new Date(lastSuccessAt).getTime();
  return Number.isFinite(elapsedMs) && elapsedMs >= 0 && elapsedMs < minHours * 3_600_000;
}

/** Selects issues admitted by an explicit initial backfill or a later forward
 * sync. Parsers return newest-first candidates. Once a source has history, the
 * first known URL is the safest frontier: admit only entries published before
 * it in the feed, never older unseen archive entries after it. Date comparison
 * is a bounded fallback for publishers that truncate the known frontier. */
export function selectPublicationCandidatesForSync(
  candidates: PublicationCandidate[],
  existing: ExistingPublicationIssue[],
  initialIssueLimit: number,
): PublicationCandidate[] {
  const existingUrls = new Set(existing.map((issue) => issue.sourceUrl));
  const unseen = candidates.filter((candidate) => !existingUrls.has(candidate.pdfUrl));
  if (!existing.length) {
    const limit = Math.min(Math.max(Math.trunc(initialIssueLimit) || 1, 1), 10);
    return unseen.slice(0, limit).reverse();
  }

  const frontierIndex = candidates.findIndex((candidate) => existingUrls.has(candidate.pdfUrl));
  if (frontierIndex >= 0) {
    const newBeforeFrontier = candidates
      .slice(0, frontierIndex)
      .filter((candidate) => !existingUrls.has(candidate.pdfUrl));
    return newBeforeFrontier.slice(-MAX_NEW_PUBLICATION_ISSUES_PER_SYNC).reverse();
  }

  const existingTimes = existing
    .map((issue) => new Date(issue.publishedAt).getTime())
    .filter(Number.isFinite);
  if (!existingTimes.length) return [];
  const newestStored = Math.max(...existingTimes);
  const newer = unseen.filter((candidate) => {
    const published = Date.parse(candidate.publishedAt);
    return Number.isFinite(published) && published > newestStored;
  });
  return newer.slice(-MAX_NEW_PUBLICATION_ISSUES_PER_SYNC).reverse();
}

export type PublicationAdapterId = "swissquote" | "pdf_feed" | "manual_upload";

export interface PublicationAdapterDescriptor {
  id: PublicationAdapterId;
  label: string;
  description: string;
  sourceKind: "website_archive" | "rss_atom" | "manual_upload";
  discoverable: boolean;
  supportsAutomaticSync: boolean;
  capabilities: readonly string[];
  defaultTitle?: string;
  defaultCategory?: string;
  defaultPrompt?: string;
  recommendedInitialIssueLimit: number;
  presetUrl?: string;
}

export interface PublicationAdapterDefinition extends PublicationAdapterDescriptor {
  matches(url: string): boolean;
  parse?: (body: string, sourceUrl: string) => PublicationCandidate[];
}

export function isSwissquoteMagazineArchive(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "https:"
      && url.hostname.toLowerCase() === "www.swissquote.com"
      && url.pathname.replace(/\/+$/, "") === "/en-ch/private/inspire/swissquote-magazine/previous-issues";
  } catch {
    return false;
  }
}

function absoluteUrl(value: string, base: string): string {
  const resolved = safeExternalUrl(new URL(decodeEntities(value), base).toString());
  if (!resolved) throw new Error("Unsupported URL scheme");
  return resolved;
}

/** Swissquote's archive is a Next page whose server-rendered payload contains
 * stable media--magazine objects. Parsing those objects gives us the original
 * PDF and cover rather than scraping decorative download buttons. */
export function parseSwissquoteMagazineArchive(html: string): PublicationCandidate[] {
  const decoded = html
    .replace(/\\"/g, '"')
    .replace(/\\u0026/g, "&")
    .replace(/\\u003c/g, "<")
    .replace(/\\u003e/g, ">");
  const out: PublicationCandidate[] = [];
  const seen = new Set<string>();
  const re = /"type":"media--magazine","lang":"en","title":"([^"]+)","cover":\{[^}]*?"src":"([^"]+)"[^}]*\},"file":\{[^}]*?"src":"([^"]+\.pdf[^"]*)"[^}]*\}[\s\S]{0,1800}?"issue":(\d+),"index":\d+,"date":"([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(decoded)) !== null) {
    let pdfUrl: string;
    try { pdfUrl = absoluteUrl(match[3], SWISSQUOTE_MAGAZINE_ARCHIVE); } catch { continue; }
    if (seen.has(pdfUrl)) continue;
    seen.add(pdfUrl);
    let coverImageUrl: string | null = null;
    try { coverImageUrl = absoluteUrl(match[2], SWISSQUOTE_MAGAZINE_ARCHIVE); } catch { coverImageUrl = null; }
    out.push({
      title: decodeEntities(match[1]),
      pdfUrl,
      publishedAt: safeDate(match[5]),
      issueNumber: match[4],
      coverImageUrl,
      description: `Swissquote Magazine issue ${match[4]}`,
    });
  }
  return out.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}

/** Generic RSS/Atom publication discovery. A source qualifies when an item
 * links to or encloses a PDF. This deliberately does not treat arbitrary PDFs
 * found inside article prose as issues. */
export function parsePdfPublicationFeed(xml: string, baseUrl: string): PublicationCandidate[] {
  const out: PublicationCandidate[] = [];
  const seen = new Set<string>();
  const blocks = [
    ...xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>/gi),
    ...xml.matchAll(/<entry[\s>]([\s\S]*?)<\/entry>/gi),
  ];
  for (const blockMatch of blocks) {
    const block = blockMatch[1];
    const title = stripHtml(stripCdata(block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "Untitled publication"));
    const enclosure = block.match(/<enclosure[^>]+url=["']([^"']+)["'][^>]*(?:type=["']application\/pdf["'])?/i)?.[1];
    const atomPdf = block.match(/<link[^>]+(?:type=["']application\/pdf["'][^>]+href|href)=["']([^"']+\.pdf(?:\?[^"']*)?)["']/i)?.[1];
    const plainLink = block.match(/<link[^>]*>([\s\S]*?\.pdf(?:\?[^<\s]*)?)[\s\S]*?<\/link>/i)?.[1]?.trim();
    const guidPdf = block.match(/<guid[^>]*>([\s\S]*?\.pdf(?:\?[^<\s]*)?)[\s\S]*?<\/guid>/i)?.[1]?.trim();
    const rawPdf = [enclosure, atomPdf, plainLink, guidPdf].find((value) => value && /\.pdf(?:$|[?#])/i.test(decodeEntities(value)));
    if (!rawPdf) continue;
    let pdfUrl: string;
    try { pdfUrl = absoluteUrl(rawPdf, baseUrl); } catch { continue; }
    if (seen.has(pdfUrl)) continue;
    seen.add(pdfUrl);
    const date = block.match(/<(?:pubDate|published|updated|dc:date)[^>]*>([\s\S]*?)<\/(?:pubDate|published|updated|dc:date)>/i)?.[1];
    const description = stripHtml(stripCdata(
      block.match(/<(?:description|summary)[^>]*>([\s\S]*?)<\/(?:description|summary)>/i)?.[1] || "",
    ));
    out.push({ title, pdfUrl, publishedAt: safeDate(date), description });
  }
  return out.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}

const PUBLICATION_ADAPTERS: readonly PublicationAdapterDefinition[] = [
  {
    id: "swissquote",
    label: "Swissquote Magazine archive",
    description: "Reads Swissquote's issue archive, original PDFs, cover images, dates, and issue numbers.",
    sourceKind: "website_archive",
    discoverable: true,
    supportsAutomaticSync: true,
    capabilities: ["website discovery", "original PDF", "cover image", "issue number", "publication-specific default structure"],
    defaultTitle: "Swissquote Magazine",
    defaultCategory: "Markets",
    defaultPrompt: SWISSQUOTE_PUBLICATION_PROMPT,
    recommendedInitialIssueLimit: 3,
    presetUrl: SWISSQUOTE_MAGAZINE_ARCHIVE,
    matches: isSwissquoteMagazineArchive,
    parse: (body) => parseSwissquoteMagazineArchive(body),
  },
  {
    id: "pdf_feed",
    label: "PDF RSS/Atom feed",
    description: "Discovers issues from RSS or Atom entries that link to or enclose original PDF files.",
    sourceKind: "rss_atom",
    discoverable: true,
    supportsAutomaticSync: true,
    capabilities: ["RSS/Atom discovery", "original PDF", "publication metadata"],
    defaultCategory: "Publications",
    recommendedInitialIssueLimit: 1,
    matches: (raw) => {
      try { return new URL(raw).protocol === "https:"; } catch { return false; }
    },
    parse: parsePdfPublicationFeed,
  },
  {
    id: "manual_upload",
    label: "Manual PDF collection",
    description: "Stores manually uploaded PDF issues. It has no remote discovery or scheduled source checks.",
    sourceKind: "manual_upload",
    discoverable: false,
    supportsAutomaticSync: false,
    capabilities: ["manual upload", "original PDF"],
    defaultTitle: "Manual publications",
    defaultCategory: "Publications",
    recommendedInitialIssueLimit: 1,
    matches: (raw) => raw.startsWith("publication://manual/"),
  },
] as const;

export function listPublicationAdapters(): PublicationAdapterDescriptor[] {
  return PUBLICATION_ADAPTERS.map(({ matches: _matches, parse: _parse, ...descriptor }) => ({ ...descriptor }));
}

export function getPublicationAdapter(id: unknown): PublicationAdapterDefinition | null {
  if (typeof id !== "string") return null;
  return PUBLICATION_ADAPTERS.find((adapter) => adapter.id === id) || null;
}

export function detectPublicationAdapter(url: string): PublicationAdapterDefinition {
  return PUBLICATION_ADAPTERS.find((adapter) => adapter.id !== "pdf_feed" && adapter.matches(url))
    || PUBLICATION_ADAPTERS.find((adapter) => adapter.id === "pdf_feed")!;
}

export function resolvePublicationAdapter(url: string, configuredId?: unknown): PublicationAdapterDefinition {
  const configured = getPublicationAdapter(configuredId);
  if (configuredId != null && String(configuredId).trim() && !configured) {
    throw new Error(`Unknown publication adapter: ${String(configuredId)}`);
  }
  const adapter = configured || detectPublicationAdapter(url);
  if (!adapter.matches(url)) throw new Error(`${adapter.label} cannot handle this source URL`);
  return adapter;
}

export function parsePublicationSource(adapterId: PublicationAdapterId, body: string, sourceUrl: string): PublicationCandidate[] {
  const adapter = getPublicationAdapter(adapterId);
  if (!adapter?.discoverable || !adapter.parse) throw new Error("This publication adapter does not support remote discovery");
  if (!adapter.matches(sourceUrl)) throw new Error(`${adapter.label} cannot handle this source URL`);
  return adapter.parse(body, sourceUrl);
}

export function validatePublicationFeedConfig(url: string, config: Record<string, unknown>): string | null {
  try {
    resolvePublicationAdapter(url, config.publication_adapter);
  } catch (error: unknown) {
    return (error as Error)?.message || "Unsupported publication adapter";
  }
  if (config.publication_prompt != null && typeof config.publication_prompt !== "string") {
    return "Publication-specific instructions must be text";
  }
  if (typeof config.publication_prompt === "string" && config.publication_prompt.length > 12000) {
    return "Publication-specific instructions must be at most 12000 characters";
  }
  if (config.publication_model != null) {
    if (typeof config.publication_model !== "string") return "Publication model override must be text";
    const model = config.publication_model.trim();
    if (model.length > 200 || /\s/.test(model)) return "Publication model override must be a valid model identifier";
  }
  if (config.auto_process != null && typeof config.auto_process !== "boolean") return "auto_process must be true or false";
  if (config.paused != null && typeof config.paused !== "boolean") return "paused must be true or false";
  return null;
}

/** Compatibility helper for older callers and persisted rows. */
export function publicationAdapterFor(url: string): PublicationAdapterId {
  return detectPublicationAdapter(url).id;
}
