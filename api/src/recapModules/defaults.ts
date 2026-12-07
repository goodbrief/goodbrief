import { DEFAULT_PROMPTS } from "../lib/prompts.js";
import type { EditionDraft, ModuleInput } from "./types.js";
import { validateEdition, validateModule } from "./validate.js";

export const dailySchedules = {
  morning: {hour: 7, days: [] as number[]},
  evening: {hour: 17, days: [] as number[]},
};

const defaultDailyLabels = {
  morning: "Morning briefing",
  evening: "Evening recap",
} as const;

const defaultEpisodeModules: readonly ModuleInput[] = [
  {key: "youtube", title: "YouTube Episodes", emoji: "🎬", kind: "prose", renderer: "prose_block", placement: "after_body",
    inputs: {sources: {feed_types: ["youtube"]}, claim: "shared"}, prompt_snippet: null},
  {key: "podcasts", title: "Podcast Episodes", emoji: "🎙️", kind: "prose", renderer: "prose_block", placement: "after_body",
    inputs: {sources: {feed_types: ["podcast"]}, claim: "shared"}, prompt_snippet: null},
  {key: "predictions", title: "Prediction Markets", emoji: "📊", kind: "prose", renderer: "prose_block", placement: "after_body",
    inputs: {sources: {feed_types: ["polymarket"]}, claim: "shared"}, prompt_snippet: null},
];

export function citedImagesModule(): ModuleInput {
  return {key: "cited_images", title: "Cited images", kind: "images", renderer: "image_gallery",
    inputs: {sources: {}, claim: "shared", record_types: ["article"], require_summary: false},
    image_selector: {from: ["article_image", "content_images"], mode: "gallery", max_per_item: 4, max_total: 48,
      dedupe: "url", filter: {field: "url", op: "contains", value: "/api/storage/cached-image/"}}};
}

export function defaultEditions(): EditionDraft[] {
  return (["morning", "evening"] as const).map(key => {
    const schedule = dailySchedules[key];
    const edition = validateEdition({
      key, label: defaultDailyLabels[key], enabled: true,
      schedule: {hour: schedule.hour, days: [...schedule.days]},
      period_mode: "default", email_enabled: false, deduplicate: false, model: null,
    });
    const modules: ModuleInput[] = [
      {key: "main", title: "Main", kind: "prose", renderer: "prose_sections", always_include: false,
        inputs: {sources: {}, record_types: ["article"], claim: "shared", require_summary: false},
        prompt_snippet: DEFAULT_PROMPTS[key]},
      ...defaultEpisodeModules,
      citedImagesModule(),
    ];
    return {edition, modules: modules.map((m, position) => validateModule({...m, position}))};
  });
}
