import type { AppRoute } from "./navigation";

export const SETTINGS_PANELS = ["settings", "recap-sections", "profile", "appearance", "ai", "source-health", "mcp", "tags", "integrations", "newsletter", "import-feeds", "navigation", "admin"] as const;
export type SettingsPanel = typeof SETTINGS_PANELS[number];
export function isSettingsPanel(panel: AppRoute["panel"]): panel is SettingsPanel {
  return panel !== null && (SETTINGS_PANELS as readonly string[]).includes(panel);
}
