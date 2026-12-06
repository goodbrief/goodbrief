// A UI sentinel, never a credential. Unchanged sentinels are resolved atomically
// in PostgreSQL, so no saved provider secret needs to make a browser round trip.
export const SAVED_KEY = "Saved key (replace or clear)";
export const SECRET_KEY_FIELDS = ["gemini", "gemini_grounding", "youtube", "x_bearer", "openrouter", "xai", "brightdata", "firecrawl"];
export function keySettingsMergeSql(parameter: number): string {
  if (!Number.isSafeInteger(parameter) || parameter < 1) throw new Error("Invalid SQL parameter");
  const clear = `v IN ('null'::jsonb, '""'::jsonb)`;
  return `(SELECT
    (CASE WHEN jsonb_typeof(preferences->'api_keys') = 'object' THEN preferences->'api_keys' ELSE '{}'::jsonb END
      - COALESCE(array_agg(k) FILTER (WHERE ${clear}), ARRAY[]::text[]))
    || COALESCE(jsonb_object_agg(k, v) FILTER (WHERE NOT (${clear}) AND v <> to_jsonb('${SAVED_KEY}'::text)), '{}'::jsonb)
    FROM jsonb_each($${parameter}::jsonb) AS kv(k,v))`;
}
const PUBLIC_KEY_FIELDS = ["gemini_free_tier", "gemini_grounding_capable", "brightdata_zone"];
export function keySettingsView(value: unknown): Record<string, unknown> {
  const keys = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const result: Record<string, unknown> = {};
  for (const key of SECRET_KEY_FIELDS) if (typeof keys[key] === "string" && keys[key]) result[key] = SAVED_KEY;
  for (const key of PUBLIC_KEY_FIELDS) if (keys[key] !== undefined) result[key] = keys[key];
  return result;
}
export function validateKeySettings(value: unknown): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid API key settings");
  for (const [key, entry] of Object.entries(value)) {
    if (![...SECRET_KEY_FIELDS, ...PUBLIC_KEY_FIELDS].includes(key)) throw new Error("Unknown API key field");
    if (entry === null || entry === "" || entry === SAVED_KEY) continue;
    if (["gemini_free_tier", "gemini_grounding_capable"].includes(key)) {
      if (typeof entry !== "boolean") throw new Error("Invalid key tier setting");
    } else if (typeof entry !== "string" || entry.length > 16000 || entry.startsWith("gbkey:")) throw new Error("Invalid API key value");
  }
}
export function redactProfilePreferences(value: unknown): Record<string, unknown> {
  const preferences = value && typeof value === "object" && !Array.isArray(value) ? structuredClone(value) as Record<string, unknown> : {};
  delete preferences.api_keys;
  delete preferences.recaps;
  delete preferences.recap_extras;
  const watchlist = preferences.market_watchlist;
  if (watchlist && typeof watchlist === "object" && "tickers" in watchlist && Array.isArray(watchlist.tickers)) {
    preferences.market_tickers = watchlist.tickers.flatMap(t => typeof t?.symbol === "string" && typeof t.label === "string"
      ? [{symbol:t.symbol,label:t.label}] : []);
  }
  if (preferences.newsletter_config && typeof preferences.newsletter_config === "object" && "resend_api_key" in preferences.newsletter_config) {
    if (preferences.newsletter_config.resend_api_key) preferences.newsletter_config.resend_api_key = SAVED_KEY;
  }
  return preferences;
}
