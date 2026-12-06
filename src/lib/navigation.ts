// Address-bar state only: never credentials, drafts, or fetched/private content.
export const panels = ["recaps", "sources", "connections", "delivery", "reading", "account", "models", "settings", "recap-sections", "source-health", "ai", "profile", "appearance", "integrations", "mcp", "newsletter", "navigation", "admin", "tags", "feeds", "newsletters", "youtube", "podcasts", "publications", "agent-news", "x", "crawlers", "predictions", "bookmarks", "notes", "stories", "import-feeds"] as const;
export const routeDefaults = {
  view: "all" as "all" | "unread" | "starred" | "tag" | "story" | "whatsnew",
  feed: null as string | null, article: null as string | null,
  listings: null as "1" | null, listingState: "", listingTab: null as "dashboard" | "listings" | "emails" | null,
  story: null as string | null, category: null as string | null,
  folder: null as string | null, tags: [] as string[], q: "",
  panel: null as typeof panels[number] | null,
  sub: "", kind: "", control: "",
  aiTab: "recaps" as "keys" | "prompts" | "recaps" | "schedules" | "usage" | "audio",
  storyTab: "ai", articleTab: "ai" as "ai" | "notes" | "files",
  digest: null as string | null, message: null as string | null,
  recapKind: "all" as "all" | "briefings" | "episodes",
  file: null as string | null,
  fileQuery:"",fileOffset:"",fileRevision:"",
  action: null as "generate-podcast" | null,
};
export type AppRoute = typeof routeDefaults;
const choices: Partial<Record<keyof AppRoute, readonly string[]>> = {
  view: ["all", "unread", "starred", "tag", "story", "whatsnew"], panel: panels,
  aiTab: ["keys", "prompts", "recaps", "schedules", "usage", "audio"],
  storyTab: ["ai", "articles", "summary","updates","activity","metrics"], articleTab: ["ai", "notes", "files"],
  listings: ["1"], listingTab: ["dashboard", "listings", "emails"], action: ["generate-podcast"],
  recapKind: ["all", "briefings", "episodes"],
};

export function readRoute(search: string): AppRoute {
  const params = new URLSearchParams(search);
  const result = { ...routeDefaults, tags: [...new Set(params.getAll("tags").filter(Boolean))] };
  for (const key of Object.keys(routeDefaults) as (keyof AppRoute)[]) {
    if (key === "tags") continue;
    const value = params.get(key);
    if (value !== null && (!choices[key] || choices[key]!.includes(value))) {
      Object.assign(result, { [key]: value || routeDefaults[key] });
    }
  }
  if (result.story) result.view = "story";
  if (result.digest || params.get("action") === "generate-podcast") result.view = "whatsnew";
  return result;
}

export function writeRouteField<K extends keyof AppRoute>(search: string, key: K, value: AppRoute[K]): string {
  const params = new URLSearchParams(search);
  // Parent changes must not accidentally retain a child destination.
  if (key === "feed" && value !== params.get("feed")) {
    params.delete("listings"); params.delete("listingState"); params.delete("listingTab");
  }
  if (key === "listings" && !value) { params.delete("listingState"); params.delete("listingTab"); }
  if (key === "article" && value !== params.get("article")) {
    params.delete("articleTab"); params.delete("message"); params.delete("file");
    params.delete("fileQuery");params.delete("fileOffset");params.delete("fileRevision");
  }
  if (key==="file" && value!==params.get("file")) {params.delete("fileQuery");params.delete("fileOffset");params.delete("fileRevision");}
  if (key === "story" && value !== params.get("story")) params.delete("storyTab");
  if (key === "articleTab") {
    if (value !== "files") {params.delete("file");params.delete("fileQuery");params.delete("fileOffset");params.delete("fileRevision");}
    if (value !== "ai") params.delete("message");
  }
  if (key === "view" && value !== "whatsnew") {
    params.delete("digest"); params.delete("action"); params.delete("recapKind");
  }
  if (key === "panel" && value !== params.get("panel")) {
    for (const child of ["sub", "kind", "control", "aiTab"]) params.delete(child);
  }
  params.delete(key);
  if (Array.isArray(value)) [...new Set(value)].forEach(item => params.append(key, item));
  else if (value !== null && value !== "" && (value !== routeDefaults[key] || key === "aiTab")) params.set(key, String(value));
  return params.toString() ? `?${params}` : "";
}
