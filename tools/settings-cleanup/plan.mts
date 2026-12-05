// Plans contain only the leaves required for rollback. Never serialize plans to logs.
import { isDeepStrictEqual as equal } from "node:util";
import { translateMarketTickers } from "../../api/src/lib/preferenceFields.ts";

export type Relation = "profiles.preferences" | "feeds.extraction_config" | "stories.research_config" | "stories.auto_enrich_schedule";
type Json = null | boolean | number | string | Json[] | { [key:string]: Json };
type Doc = Record<string, Json>;
export type Image = {present:boolean; value:Json};
export type Change = {relation:Relation; id:string|null; path:string[]; before:Image; after:Image; ancestor?:boolean};
export type OwnerData = {preferences:Doc; feeds:{id:string; config:Doc}[]; stories:{id:string; schedule:string|null; research:Doc}[]};
const absent:Image = {present:false,value:null};
const present = (value:Json):Image => ({present:true,value});
export const object = (v:unknown):v is Doc => v !== null && typeof v === "object" && !Array.isArray(v);

export function parseScheduleObject(raw: string): Doc | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return object(parsed) ? parsed : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export function image(doc:Json,path:string[]):Image {
  let current = doc;
  for (const segment of path) {
    if (!object(current) || !Object.hasOwn(current,segment)) return absent;
    current = current[segment];
  }
  return present(current);
}

export async function plan(data:OwnerData) {
  const changes:Change[] = [];
  const review = new Set<string>();
  function writer(relation:Relation,id:string|null,doc:Doc) {
    return (path:string[], after:Image, guard=false) => {
      const before = image(doc,path);
      if (!guard && equal(before,after)) return;
      if (path.length === 2) {
        const parent = image(doc,path.slice(0,1));
        if (parent.present && !object(parent.value)) { review.add(path.join(".")); return; }
        if (!parent.present && after.present) changes.push({relation,id,path:path.slice(0,1),before:absent,after:present({}),ancestor:true});
      }
      changes.push({relation,id,path,before,after});
    };
  }
  const prefs = data.preferences;
  const pref = writer("profiles.preferences",null,prefs);
  for (const path of [["last_seen_digest_id"],["model_preferences","recap_signal_filter"],["byok_only"]]) pref(path,absent);
  const legacyFlag = image(prefs,["api_keys","gemini_grounding_capable"]);
  const canonicalFlag = image(prefs,["api_keys","gemini_free_tier"]);
  if (typeof legacyFlag.value === "boolean" && !canonicalFlag.present) {
    pref(["api_keys","gemini_grounding_capable"],legacyFlag,true);
    pref(["api_keys","gemini_free_tier"],present(!legacyFlag.value));
  }
  const locations = image(prefs,["weather","locations"]);
  if ((!locations.present || Array.isArray(locations.value) && !locations.value.length) && object(prefs.weather)) {
    const {city,lat,lon,activeLocationId} = prefs.weather;
    if ([city,lat,lon].some(v => v !== undefined)) {
      if (typeof city === "string" && city.trim() && city.length<=200 && typeof lat==="number" && Math.abs(lat)<=90 &&
          typeof lon==="number" && Math.abs(lon)<=180) {
        const id = typeof activeLocationId === "string" && activeLocationId.length && activeLocationId.length<=100 ? activeLocationId : "legacy-location";
        pref(["weather","locations"],present([{id,city,lat,lon}]));
        for (const k of ["city","lat","lon","activeLocationId"]) pref(["weather",k],image(prefs,["weather",k]),true);
      } else review.add("weather.locations");
    }
  }
  const saved = image(prefs,["market_watchlist","tickers"]);
  if (Object.hasOwn(prefs,"market_tickers")) {
    const old = prefs.market_tickers;
    if (!Array.isArray(old)) review.add("market_tickers");
    else if (saved.present) {
      const labels = (value:Json[]) => value.map(item => object(item) ? {symbol:item.symbol,label:item.label} : null);
      if (!Array.isArray(saved.value) || !equal(labels(old),labels(saved.value))) review.add("market_tickers");
    } else if (old.some(item => !object(item) || Object.keys(item).some(k => !["symbol","label"].includes(k)))) {
      review.add("market_tickers");
    } else {
      try {
        const list = await translateMarketTickers(old as Doc[]);
        pref(["market_watchlist","tickers"],present(list.tickers));
        pref(["market_tickers"],present(old),true);
      } catch { review.add("market_tickers"); }
    }
  }
  for (const {id,config} of data.feeds) {
    if (!object(config)) continue;
    const set = writer("feeds.extraction_config",id,config);
    if (!Object.hasOwn(config,"fetch_via") && config.fetch_via_firecrawl === true) {
      set(["fetch_via"],present("firecrawl")); set(["fetch_via_firecrawl"],present(true),true);
    }
    if (!Object.hasOwn(config,"frequency") && Object.hasOwn(config,"schedule")) {
      if (["hourly","daily","weekly","every_x_days","monthly"].includes(String(config.schedule)) && typeof config.schedule==="string") {
        set(["frequency"],present(config.schedule)); set(["schedule"],present(config.schedule),true);
      } else review.add("feeds.schedule");
    }
  }
  for (const {id,schedule,research} of data.stories) {
    if (object(research)) writer("stories.research_config",id,research)(["max_output_tokens"],absent);
    if (!schedule) continue;
    const parsed = parseScheduleObject(schedule);
    if (!parsed) continue;
    const normalized={...parsed};
    for (const [old,key,max] of [["day_of_week","days",6],["day_of_month","day",31]] as const) {
      if (!Object.hasOwn(parsed,old) || Object.hasOwn(parsed,key)) continue;
      const value=parsed[old];
      if (typeof value!=="number" || !Number.isInteger(value) || value<(key==="day"?1:0) || value>max) {
        review.add("stories."+old); continue;
      }
      normalized[key] = key==="days" ? [value] : value;
    }
    if (!equal(normalized,parsed)) changes.push({relation:"stories.auto_enrich_schedule",id,path:[],
      before:present(schedule),after:present(JSON.stringify(normalized))});
  }
  return {changes,review};
}
