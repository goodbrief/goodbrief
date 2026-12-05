import type { CustomRecapModule } from "../recapModules/types.js";
import type { Hono, MiddlewareHandler } from "hono";
import type { LibraryResource } from "../lib/mcpLibraryResources.js";

export interface CrawlerHandler {
  matches(url: string): boolean;
  schema: object;
  read(url: string, previous: Record<string, unknown> | null): Promise<{
    data: object;
    changeHtml(): string;
  }>;
}

interface RouteGuards {
  requireAuth: MiddlewareHandler;
  requireCron: MiddlewareHandler;
}

/** Trusted, build-time extensions. Request data never registers an adapter. */
export interface FeatureAdapter {
  tickers?: Array<{ symbol: string; label: string; type: string }>;
  recap?: { id: string; title: string; emoji: string; prompt(episodeRules: string): string };
  recapModules?: CustomRecapModule[];
  /** @deprecated Legacy recap compatibility and import only. */
  suppliedPhotos?: { section: string; fallbackTitle: string };
  /** @deprecated Legacy recap compatibility and import only. */
  recapRules?: RecapRule[];
  newsletter?: { subtype: string; icon: string; sourceLabel: string; libraryLabel: string; toolHelp: string };
  prompts?: Record<string, string>;
  crawler?: CrawlerHandler;
  library?: Array<{ resource: LibraryResource; searchColumns: string[] }>;
  contentRoutes?(router: Hono, guards: RouteGuards): void;
  storyRoutes?(router: Hono, guards: RouteGuards): void;
}

interface RecapArticle {
  image_url?: string;
  recap_section?: string;
}

export interface RecapRule {
  heading: string;
  prompt: string;
  matches(article: RecapArticle): boolean;
  matchesEvaluation?(article: RecapArticle): boolean;
}
