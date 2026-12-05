import { isDeepStrictEqual } from "node:util";
import { validateWidgetConfig } from "./validate.js";
import type { UserPreferences } from "../lib/userPreferences.js";
import type { ModuleInput, WidgetConfig } from "./types.js";

export type SharedWidgetPreferences = Pick<UserPreferences, "weather" | "market_watchlist">;

export function resolveWidgetSelection(renderer: string, config: WidgetConfig, prefs: SharedWidgetPreferences = {}): WidgetConfig {
  let resolved = config;
  if (config.selection !== "explicit") resolved = "locations" in config
    ? { ...config, locations: prefs.weather?.locations ?? [] }
    : { ...config, tickers: prefs.market_watchlist?.tickers ?? [] };
  validateWidgetConfig(renderer, resolved);
  return resolved;
}

function items(config: WidgetConfig) {
  return "locations" in config ? config.locations : config.tickers;
}

// Existing editors round-trip the widget config and change its list or display options.
// Editing the actual list creates an override, even when the editor echoed a shared marker.
export function widgetSelectionForEdit<T extends Partial<ModuleInput>>(edit: T, saved?: ModuleInput): T {
  const config = edit?.widget_config;
  if (!config || typeof config !== "object" || Array.isArray(config)) return edit;
  const previous = saved?.widget_config;
  const listChanged = !previous || !isDeepStrictEqual(items(config), items(previous));
  let selection = config.selection;
  if (listChanged && previous && selection === previous.selection) selection = "explicit";
  if (selection === undefined) selection = listChanged ? "explicit" : previous.selection ?? "shared";
  return { ...edit, widget_config: { ...config, selection } };
}
