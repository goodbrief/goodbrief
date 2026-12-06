import { DEFAULT_MODEL_PREFERENCES } from "./aiModels.js";
import { DEFAULT_FEATURE_PROMPTS } from "./featurePrompts.js";
import { queryOne as read } from "./boundedReadDb.js";
import { queryOne } from "./db.js";
import { marketWatchlistError } from "./marketSettings.js";
import { marketInstrumentType } from "./marketQuotes.js";
import { projectSettings, validateControl } from "./mcpControlSchema.js";
import { editionPreferenceMessage, revisionSchema, settingsGroups, settingsPatchSchema, widgetPreferenceSchema, type SettingsGroup } from "./settingsFields.js";
import { normalizeRecapOutputLanguage } from "./recapLanguage.js";
import { storedTimeZone } from "./scheduleTimeZone.js";
import { validateTtsSettings } from "./ttsConfig.js";

export class PreferenceError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 | 503 = 400) { super(message); }
}
type Fields = Record<string, unknown>;
function isObject(value: unknown): value is Fields {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function mergeFields(previous: Fields, patch: Fields): Fields {
  const result = {...previous};
  for (const [key, value] of Object.entries(patch)) {
    result[key] = isObject(value) ? mergeFields(isObject(previous[key]) ? previous[key] : {}, value) : value;
  }
  return result;
}

// Per-edition model overrides used to share a record with unrelated feature models.
// Inspect only submitted keys so a stale stored override cannot block another edit.
async function rejectEditionPreferenceWrites(owner: string, patch: Fields) {
  const modelKeys = Object.keys(isObject(patch.model_preferences) ? patch.model_preferences : {});
  const promptKeys = Object.keys(isObject(patch.custom_prompts) ? patch.custom_prompts : {});
  const keys = [...new Set([...modelKeys, ...promptKeys])];
  if (!keys.length) return;
  if (keys.some(key => key === "morning" || key === "evening" || key === "custom")) throw new PreferenceError(editionPreferenceMessage);
  const ambiguous = keys.filter(key => !Object.hasOwn(DEFAULT_MODEL_PREFERENCES, key) && !Object.hasOwn(DEFAULT_FEATURE_PROMPTS, key));
  if (ambiguous.length && await read("SELECT 1 FROM recap_editions WHERE user_id=$1 AND key=ANY($2::text[]) LIMIT 1", [owner, ambiguous]))
    throw new PreferenceError(editionPreferenceMessage);
}

export function normalizePreferenceValues(partial: Fields) {
  if (Object.hasOwn(partial, "time_zone")) partial.time_zone = storedTimeZone(partial.time_zone);
  if (Object.hasOwn(partial, "recaps") || Object.hasOwn(partial, "recap_extras"))
    throw new PreferenceError("Edit recap editions and their modules to change recap settings.");
  if (Object.hasOwn(partial, "tts")) validateTtsSettings(partial.tts);
  if (Object.hasOwn(partial, "recap_output_language")) partial.recap_output_language = normalizeRecapOutputLanguage(partial.recap_output_language);
  const youtube = isObject(partial.model_preferences) && partial.model_preferences.youtube_summary;
  if (typeof youtube === "string" && youtube.includes("/"))
    throw new Error("YouTube summaries require the native Gemini API — OpenRouter models can't be used for that feature.");
  const fallback = isObject(partial.ai_fallback) ? partial.ai_fallback : {};
  const backup = fallback.openrouter_model;
  if (typeof backup === "string" && backup.trim() && !backup.includes("/"))
    throw new Error("The quota backup must be an OpenRouter model slug in vendor/model format.");
  if (fallback.openrouter_on_429 === true && !String(backup || "").trim())
    throw new Error("Choose an OpenRouter backup model before enabling OpenRouter quota/high-demand fallback.");
}

export async function translateMarketTickers(tickers: Fields[], previousList: unknown = {}) {
  const saved = isObject(previousList) ? previousList : {};
  const error = marketWatchlistError({tickers});
  if (error) throw new PreferenceError(error);
  const resolve = async (ticker: Fields) => {
    const symbol = (ticker.symbol as string).toUpperCase();
    const previous = Array.isArray(saved.tickers) && saved.tickers.find((item: Fields) => typeof item?.symbol === "string" && item.symbol.toUpperCase() === symbol);
    let type = previous?.type;
    if (!type) {
      try { type = await marketInstrumentType(symbol); }
      catch { throw new PreferenceError("Unable to resolve a watchlist instrument. Review the list and retry.",503); }
    }
    return {...previous,label:ticker.label,symbol,type};
  };
  const list = [];
  for (let start=0; start<tickers.length; start+=5) {
    list.push(...await Promise.all(tickers.slice(start,start+5).map(resolve)));
  }
  return {...saved,tickers:list};
}

async function snapshot(owner: string, roots: string[]) {
  // Only the requested profile roots cross the DB boundary. The inbox has a
  // credential-bearing sibling, so project its single editable leaf in SQL.
  const row = await read(`SELECT xmin::text AS version, (SELECT COALESCE(jsonb_object_agg(k,
    CASE WHEN k='newsletter_config' THEN jsonb_build_object('inbound_email_domain',v->'inbound_email_domain') ELSE v END),'{}')
    FROM jsonb_each(preferences) e(k,v) WHERE k=ANY($2::text[])) AS settings
    FROM profiles WHERE user_id=$1`,[owner,roots]);
  if (!row) throw new PreferenceError("Profile not found",404);
  return row;
}
export async function readPreferenceFields(owner: string, group: SettingsGroup) {
  const schema = settingsGroups[group];
  const roots = Object.keys(schema.properties!);
  if (group === "legacy") roots.push("market_watchlist");
  const row = await snapshot(owner,roots);
  if (group === "legacy" && Array.isArray(row.settings.market_watchlist?.tickers))
    row.settings.market_tickers = row.settings.market_watchlist.tickers;
  return {version:row.version, settings:projectSettings(row.settings,schema)};
}
export async function patchPreferenceFields(owner: string, group: SettingsGroup, body: Fields) {
  try { validateControl(body,settingsPatchSchema(group)); }
  catch (e) { throw new PreferenceError((e as Error).message); }
  const patch = {...(body.settings as Fields)};
  await rejectEditionPreferenceWrites(owner, patch);
  if (isObject(patch.model_preferences)) {
    const models = {...patch.model_preferences};
    delete models.recap_signal_filter;
    patch.model_preferences = models;
  }
  const {merged, version} = await preparePreferenceFields(owner, patch, body.expected_version);
  const inbox = merged.newsletter_config;
  delete merged.newsletter_config;
  // The snapshot contains only the editable inbox leaf. Keep credential-bearing siblings in SQL.
  const extra = inbox ? ["'newsletter_config', COALESCE(preferences->'newsletter_config','{}') || $3::jsonb"] : [];
  const updated = await writePreferenceFields(owner, merged, version, extra, inbox ? [JSON.stringify(inbox)] : []);
  return group === "legacy" ? {success:true} : {success:true,version:updated.version};
}

// The submitted array controls membership and order. Older clients can omit per-symbol settings.
function mergeWatchlistTickers(previous: unknown, tickers: Fields[]) {
  if (!Array.isArray(previous)) return tickers;
  return tickers.map(ticker => {
    const symbol = (ticker.symbol as string).toUpperCase();
    const saved = previous.find(item => typeof item?.symbol === "string" && item.symbol.toUpperCase() === symbol);
    const merged = {...saved, ...ticker};
    if ((ticker.offHoursMode === "auto" || ticker.offHoursMode === "off") && !Object.hasOwn(ticker, "futuresSymbol"))
      delete merged.futuresSymbol;
    return merged;
  });
}

async function preparePreferenceFields(owner: string, patch: Fields, expectedVersion?: unknown) {
  const roots = Object.keys(patch).map(k => k === "market_tickers" ? "market_watchlist" : k);
  const row = await snapshot(owner,roots);
  if (expectedVersion !== undefined && expectedVersion !== row.version)
    throw new PreferenceError("Settings changed. Read the current version and retry.",409);
  if (Object.hasOwn(patch,"market_tickers")) {
    patch.market_watchlist = await translateMarketTickers(patch.market_tickers as Fields[],row.settings.market_watchlist);
    delete patch.market_tickers;
  } else if (isObject(patch.market_watchlist) && Array.isArray(patch.market_watchlist.tickers)) {
    patch.market_watchlist = {...patch.market_watchlist,
      tickers: mergeWatchlistTickers(row.settings.market_watchlist?.tickers, patch.market_watchlist.tickers)};
  }
  const merged = mergeFields(row.settings,patch);
  if (Object.hasOwn(merged, "market_watchlist")) {
    const list = merged.market_watchlist;
    const error = marketWatchlistError(isObject(list) ? {tickers: [], ...list} : list);
    if (error) throw new PreferenceError(error);
  }
  try { normalizePreferenceValues(merged); }
  catch (e) { throw new PreferenceError((e as Error).message); }
  return {merged, version: row.version as string};
}

/** Prepare one general profile write, including any widget leaves from a versioned snapshot. */
export async function prepareGeneralPreferencePatch(owner: string, partial: Fields) {
  await rejectEditionPreferenceWrites(owner, partial);
  const expectedVersion = partial.expected_version;
  delete partial.expected_version;
  const patch: Fields = {};
  for (const key of Object.keys(widgetPreferenceSchema.properties!)) {
    if (Object.hasOwn(partial, key)) patch[key] = partial[key];
  }
  // A client may echo its last profile read. Only the forecast refresh owns the cache.
  if (isObject(patch.weather)) delete patch.weather.cache;
  if (Object.hasOwn(patch, "market_watchlist")) delete patch.market_tickers;
  try {
    if (expectedVersion !== undefined) validateControl(expectedVersion, revisionSchema);
    validateControl(patch, widgetPreferenceSchema);
  } catch (error) { throw new PreferenceError((error as Error).message); }
  if (!Object.keys(patch).length) return expectedVersion as string | undefined;
  const {merged, version} = await preparePreferenceFields(owner, patch, expectedVersion);
  delete partial.market_tickers;
  Object.assign(partial, merged);
  return version;
}

/** SQL fragments are built by the route from fixed field names. Values start at $3. */
export async function writePreferenceFields(owner: string, patch: Fields, version?: string,
  extraFields: string[] = [], extraValues: unknown[] = []) {
  const values: unknown[] = [owner, JSON.stringify(patch), ...extraValues];
  const extra = extraFields.length ? ` || jsonb_build_object(${extraFields.join(", ")})` : "";
  if (version !== undefined) values.push(version);
  const fence = version === undefined ? "" : ` AND xmin::text=$${values.length}`;
  const updated = await queryOne(`UPDATE profiles SET preferences=COALESCE(preferences,'{}'::jsonb) || $2::jsonb${extra}
    WHERE user_id=$1${fence} RETURNING xmin::text AS version`, values);
  if (!updated) {
    if (version === undefined) throw new PreferenceError("Profile not found",404);
    throw new PreferenceError("Settings changed. Read the current version and retry.",409);
  }
  return updated;
}
