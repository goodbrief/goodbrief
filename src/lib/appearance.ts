import { fetchProfile, invalidateProfileReads } from "@/lib/profileApi";

export type AppTheme = "standard" | "bloomberg" | "apple" | "swiss";
export type ColorMode = "system" | "light" | "dark";
export interface Appearance { theme: AppTheme; colorMode: ColorMode }
export const APPEARANCE_CHANGED = "goodbrief:appearance-changed";
export const DEFAULT_APPEARANCE: Appearance = { theme: "standard", colorMode: "system" };

export function normalizeAppearance(value: unknown): Appearance {
  const prefs = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    theme: ["standard", "bloomberg", "apple", "swiss"].includes(prefs.theme as string)
      ? prefs.theme as AppTheme : "standard",
    colorMode: ["system", "light", "dark"].includes(prefs.colorMode as string)
      ? prefs.colorMode as ColorMode : "system",
  };
}

export function applyTheme(theme: AppTheme) {
  const root = document.documentElement;
  root.classList.remove("theme-bloomberg", "theme-apple", "theme-swiss");
  if (theme !== "standard") root.classList.add(`theme-${theme}`);
}

// Cache only these two non-sensitive fields, never the full profile or API keys.
export function readAppearance(userId: string): Appearance {
  try { return normalizeAppearance(JSON.parse(localStorage.getItem(`gb-appearance:${userId}`) || "null")); }
  catch { return DEFAULT_APPEARANCE; }
}
export function cacheAppearance(userId: string, appearance: Appearance) {
  try { localStorage.setItem(`gb-appearance:${userId}`, JSON.stringify(normalizeAppearance(appearance))); }
  catch { /* Storage can be unavailable in private/restricted WebKit contexts. */ }
}

// Bypass the long-lived preferences cache. Only concurrent, same-token reads
// share a request; a suspended PWA resume still fetches fresh server state.
export async function fetchAppearance(): Promise<Appearance> {
  const result = await fetchProfile();
  return normalizeAppearance(result.preferences);
}

export function publishAppearance(userId: string, appearance: Appearance) {
  invalidateProfileReads();
  const normalized = normalizeAppearance(appearance);
  cacheAppearance(userId, normalized);
  window.dispatchEvent(new CustomEvent(APPEARANCE_CHANGED, { detail: { userId, appearance: normalized } }));
}
