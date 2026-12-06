import type { ModuleInput } from "./types.js";

export const dailySchedules = {
  morning: {hour: 7, days: [] as number[]},
  evening: {hour: 17, days: [] as number[]},
};

export function citedImagesModule(): ModuleInput {
  return {key: "cited_images", title: "Cited images", kind: "images", renderer: "image_gallery",
    inputs: {sources: {}, claim: "shared", record_types: ["article"], require_summary: false},
    image_selector: {from: ["article_image", "content_images"], mode: "gallery", max_per_item: 4, max_total: 48,
      dedupe: "url", filter: {field: "url", op: "contains", value: "/api/storage/cached-image/"}}};
}
