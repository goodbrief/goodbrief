import { array, boolean, choice, integer, object, record, string, USER_SETTINGS_SCHEMA, type Schema } from "./mcpControlSchema.js";

const legacy = USER_SETTINGS_SCHEMA.properties!;
const timeframe = choice("1d", "1w", "ytd", "5y");
const weather = object({...legacy.weather.properties, activeLocationId: string(100)});
const ticker = object({symbol: string(40), label: string(120), type: string(40),
  offHoursMode: choice("auto", "off", "custom"), futuresSymbol: string(40)}, ["symbol","label","type"]);
const watchlist = object({tickers: array(ticker,50), timeframe, showMinMax: boolean});
const extras = legacy.recap_extras.properties!.morning.properties!;
const weatherExtras = object({...extras.weather.properties, forecastDays: integer(1,7)});
// The general PATCH also accepts the older single-location and untyped ticker shapes.
const location = weather.properties!.locations.items!.properties!;
const httpTickers = array(object(ticker.properties!, ["symbol", "label"]), 50);
export const widgetPreferenceSchema = object({
  weather: object({...weather.properties, city: location.city, lat: location.lat, lon: location.lon}),
  market_watchlist: object({...watchlist.properties, tickers: httpTickers}),
  market_tickers: httpTickers,
  recap_extras: record(object({weather: weatherExtras, stocks: extras.stocks})),
});
const email = object({emailEnabled: boolean});
const navigation = object(Object.fromEntries(["navOrder","navHidden","collapsedCategories"].map(key => [key,array(string(160),100)])));
navigation.additionalProperties = boolean;
const allModels = object({model_preferences: legacy.model_preferences, custom_prompts: legacy.custom_prompts,
  llm_caps: legacy.llm_caps, ai_fallback: legacy.ai_fallback});
export const settingsGroups = {
  legacy: USER_SETTINGS_SCHEMA,
  weather: object({weather, recap_extras: record(object({weather:weatherExtras}))}),
  watchlist: object({market_watchlist: watchlist, recap_extras: record(object({stocks:extras.stocks}))}),
  navigation: object({sidebar_sections:navigation, top_stories_enabled:boolean}),
  appearance: object({theme:legacy.theme, colorMode:legacy.colorMode}),
  email: object({recaps:record(email), youtube_episode_recap:email, podcast_episode_recap:email}),
  models: allModels,
  preferences: object({model_preferences: legacy.model_preferences}),
  caps: object({llm_caps: legacy.llm_caps}),
  prompts: object({custom_prompts: legacy.custom_prompts}),
  fallbacks: object({ai_fallback: legacy.ai_fallback}),
  profile: object({time_zone:legacy.time_zone}),
  processing: object({podcast_stt:legacy.podcast_stt}),
  inbox: object({newsletter_config:object({inbound_email_domain:{...string(253),pattern:"^[a-zA-Z0-9.-]+$"}})}),
  history: object({dismissed_digests:record({type:"boolean",enum:[true]})}),
} satisfies Record<string,Schema>;
export type SettingsGroup = keyof typeof settingsGroups;
export const revisionSchema = {...string(10),pattern:"^[0-9]{1,10}$"};
export function settingsPatchSchema(group: SettingsGroup) {
  return object({settings:settingsGroups[group], expected_version:revisionSchema}, ["settings",...(group === "legacy" ? [] : ["expected_version"])]);
}
