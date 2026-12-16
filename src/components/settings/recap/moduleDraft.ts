import type { CustomCodeInfo, Edition, EditionInput, ModuleInput, ModuleTypeInfo, RecapModule } from "@/lib/recapModulesApi";

export interface ModuleChoice {
  kind: ModuleInput["kind"]; renderer: ModuleInput["renderer"]; code?: CustomCodeInfo;
}
export function moduleChoices(types: ModuleTypeInfo[]): ModuleChoice[] {
  return types.flatMap(({ kind, renderers, registry = [] }) => renderers.flatMap(renderer => [
    { kind, renderer }, ...registry.map(code => ({ kind, renderer, code })),
  ]));
}
export function typeLabel(choice: ModuleChoice) {
  const renderer = choice.renderer.replace(/_/g, " ");
  if (choice.code) return "Custom code · " + choice.code.id + " · " + renderer;
  if (choice.kind === "custom") return "Custom · " + renderer;
  return renderer.charAt(0).toUpperCase() + renderer.slice(1);
}
export function initialModule({ kind, renderer, code }: ModuleChoice): ModuleInput {
  const thumbnails = renderer === "image_thumbnails";
  return {
    kind, renderer, key: "", title: "", enabled: true, inputs: { sources: {}, claim: "shared" },
    placement: kind === "data_widget" ? "after_body" : "body", prompt_snippet: null, always_include: false,
    ...(kind === "images" && { image_selector: {
      from: ["content_images"], max_per_item: 1, max_total: 12, dedupe: "url", mode: thumbnails ? "thumbnails" : "gallery",
    } }),
    ...(kind === "data_widget" && { widget_config: renderer === "weather" ? { locations: [], forecastDays: 3, metrics: [] } : { tickers: [], timeframe: "1d" } }),
    ...(kind === "custom" && { custom_ref: code ? { registry_id: code.id, version: code.version } : { declarative: {} } }),
  };
}

// Only send writable fields; the server owns identity, revision and timestamps.
export function moduleInput(row: RecapModule): ModuleInput {
  const { key, title, emoji, kind, renderer, enabled, inputs, placement, prompt_snippet, always_include, custom_ref, widget_config, image_selector } = row;
  return { key, title, emoji, kind, renderer, enabled, inputs, placement, prompt_snippet, always_include, custom_ref, widget_config, image_selector };
}
export function editionInput(row: Edition): EditionInput {
  const { key, label, enabled, schedule, email_enabled, period_mode, deduplicate, model, audio } = row;
  return { key, label, enabled, schedule, email_enabled, period_mode, deduplicate, model, audio };
}
export function moduleProblem(input: ModuleInput) {
  if (!input.title.trim()) return "Enter a section title.";
  if (!/^[a-z][a-z0-9_-]{0,79}$/.test(input.key)) return "Use a key starting with a lowercase letter, followed by lowercase letters, numbers, hyphens or underscores (up to 80 characters).";
  if ((input.prompt_snippet?.length ?? 0) > 20000) return "Keep the prompt within 20,000 characters.";
  if (input.kind === "custom" && input.custom_ref && "declarative" in input.custom_ref) {
    const { template, prompt_snippet } = input.custom_ref.declarative;
    if (!template?.trim() && !prompt_snippet?.trim() && !input.prompt_snippet?.trim()) return "Enter a custom template or prompt snippet.";
  }
  const sel = input.image_selector;
  if (sel) {
    if (!sel.from.length) return "Select at least one image source.";
    if (sel.from.includes("record_field") && !sel.record_field?.trim()) return "Enter the image record field path.";
    if (!Number.isInteger(sel.max_per_item) || sel.max_per_item < 1 || sel.max_per_item > 24) return "Choose 1 to 24 images per item.";
    if (!Number.isInteger(sel.max_total) || sel.max_total < 1 || sel.max_total > 48) return "Choose 1 to 48 images per section.";
    if (/[{}]/.test((sel.caption_template ?? "").replace(/{{(?:caption|alt|title|source)}}/g, ""))) return "Use only caption, alt, title or source in caption placeholders.";
  }
  return "";
}
