import type { AppRoute } from "./navigation";

export const settingsPages = {
  recaps: { editions: "Editions", sections: "Sections" },
  sources: { manage: "Manage sources", policies: "Recap policies", extraction: "Extraction", schedules: "Source schedules", processing: "Source processing", monitoring: "Story monitoring", "monitoring-charts": "Story charts", health: "Source health", import: "Import feeds", "newsletter-inbox": "Newsletter inbox", integrations: "Integrations" },
  connections: { assistants: "AI assistants", "provider-keys": "Provider keys", x: "X authorization" },
  delivery: { "recap-email": "Recap emails", "source-review": "Source review" },
  reading: { appearance: "Appearance", navigation: "Navigation", tags: "Tags", "top-stories": "Top Stories" },
  account: { profile: "Profile", "sign-in": "Sign-in", security: "Security" },
  models: { features: "Feature models", prompts: "Feature prompts", fallbacks: "Fallbacks", budgets: "Budgets & usage" },
  admin: { health: "Health", access: "Access" },
} as const;

export type Category = keyof typeof settingsPages;
export type SettingsPanel = Category | "settings";
export const sourceKinds = {
  feeds: "RSS feeds", newsletters: "Newsletters", youtube: "YouTube", podcasts: "Podcasts",
  publications: "Publications", "agent-news": "Agent News", x: "X", crawlers: "Crawlers",
  predictions: "Predictions", bookmarks: "Bookmarks", notes: "Notes",
} as const;

export function isSettingsPanel(panel: AppRoute["panel"]): panel is SettingsPanel {
  return panel === "settings" || (panel !== null && Object.prototype.hasOwnProperty.call(settingsPages, panel));
}

export function settingsDestination(search: string, panel: SettingsPanel, sub?: string, hash = "", kind?: string) {
  const params = new URLSearchParams(search);
  for (const key of ["sub", "kind", "aiTab", "control"]) params.delete(key);
  params.set("panel", panel);
  if (sub) params.set("sub", sub);
  if (kind) params.set("kind", kind);
  return { search: "?" + params, hash };
}

const aliases: Record<string, [Category, string]> = {
  "recap-sections": ["recaps", "sections"], profile: ["account", "profile"],
  appearance: ["reading", "appearance"], navigation: ["reading", "navigation"], tags: ["reading", "tags"],
  integrations: ["sources", "integrations"], "import-feeds": ["sources", "import"], newsletter: ["sources", "newsletter-inbox"],
  mcp: ["connections", "assistants"], "source-health": ["sources", "health"], stories: ["sources", "monitoring"],
};
const aiTabs: Record<string, [Category, string]> = {
  recaps: ["recaps", "editions"], schedules: ["recaps", "editions"], audio: ["recaps", "editions"],
  prompts: ["models", "prompts"], usage: ["models", "budgets"], keys: ["connections", "provider-keys"],
};

/** Resolve the address before mounting an editor. An old control bookmark wins over its tab. */
export function canonicalSettings(search: string, hash: string) {
  const params = new URLSearchParams(search);
  const panel = params.get("panel") || "";
  if (panel === "settings") return { search, hash };
  let page: [Category, string];
  let anchor = hash;
  let control = "";
  let kind: string | undefined;
  if (panel === "ai") {
    const tab = params.get("aiTab") || "";
    if (/^#(tts-|personal-audio-feed-|recap-speech-title$)/.test(hash)) {
      page = ["recaps", "editions"]; anchor = "#audio"; control = hash.slice(1);
    } else if (/^#recap-(output-language$|deduplicate-)/.test(hash)) page = ["recaps", "editions"];
    else if (/^#(firecrawl|brightdata)-key-settings$/.test(hash)) page = ["connections", "provider-keys"];
    else if (hash === "#openrouter-fallback-models") page = ["models", "fallbacks"];
    else if (/^#podcast-stt-(settings|model)$/.test(hash)) {
      page = ["sources", "processing"]; anchor = "#podcast-stt"; control = hash.slice(1);
    } else {
      page = Object.prototype.hasOwnProperty.call(aiTabs, tab) ? aiTabs[tab] : ["models", "features"];
      if (tab === "audio" || tab === "schedules") anchor = "#" + tab;
    }
  } else if (panel === "profile" && hash === "#delete-account-email") page = ["account", "security"];
  else if (Object.prototype.hasOwnProperty.call(aliases, panel)) page = aliases[panel];
  else if (Object.prototype.hasOwnProperty.call(sourceKinds, panel)) { page = ["sources", "manage"]; kind = panel; }
  else if (Object.prototype.hasOwnProperty.call(settingsPages, panel)) {
    const pages = settingsPages[panel as Category];
    if (Object.prototype.hasOwnProperty.call(pages, params.get("sub") || "")) return { search, hash };
    page = [panel as Category, Object.keys(pages)[0]];
  } else return { search, hash };
  const target = settingsDestination(search, ...page, anchor, kind);
  if (control) target.search += "&control=" + encodeURIComponent(control);
  return target;
}
