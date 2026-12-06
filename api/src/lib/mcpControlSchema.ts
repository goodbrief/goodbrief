import { storedTimeZone } from "./scheduleTimeZone.js";

// Small closed JSON-schema subset, shared by tool discovery and runtime validation.
// Never trust a client to enforce tool schemas.
export type Schema = {
  type?: string; default?: unknown; anyOf?: Schema[]; properties?: Record<string, Schema>; required?: string[];
  additionalProperties?: false | Schema; enum?: unknown[]; pattern?: string;
  format?: "iana-time-zone";
  maxLength?: number; minLength?: number; minimum?: number; maximum?: number;
  items?: Schema; maxItems?: number; maxProperties?: number;
};
export const string = (maxLength=4000): Schema => ({type:'string',maxLength});
export const boolean: Schema = {type:'boolean'};
export const integer = (minimum:number,maximum:number): Schema => ({type:'integer',minimum,maximum});
const number = (minimum:number,maximum:number): Schema => ({type:'number',minimum,maximum});
export const choice = (...values:string[]): Schema => ({type:'string',enum:values});
export const object = (properties:Record<string,Schema>,required:string[]=[]): Schema => ({type:'object',properties,required,additionalProperties:false});
export const array = (items:Schema,maxItems=100): Schema => ({type:'array',items,maxItems});
export const uuid: Schema = {...string(36),pattern:'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'};
export const record = (value:Schema): Schema => ({type:'object',additionalProperties:value,maxProperties:100});
export function validateControl(value:unknown,schema:Schema,path='arguments'): void {
  const fail=()=>{throw new Error(`Invalid or unsupported field: ${path}`);};
  if (schema.format === 'iana-time-zone') storedTimeZone(value);
  if(schema.anyOf) {
    for(const candidate of schema.anyOf){try{validateControl(value,candidate,path);return;}catch{/* try the next closed alternative */}}
    return fail();
  }
  if(schema.enum&&!schema.enum.includes(value))fail();
  switch(schema.type) {
    case 'object': {
      if(!value||typeof value!=='object'||Array.isArray(value))return fail();
      const entries=Object.entries(value);
      if(entries.length>(schema.maxProperties??100))fail();
      for(const key of schema.required||[])if(!Object.prototype.hasOwnProperty.call(value,key))fail();
      for(const [key,child] of entries) {
        if(!/^[a-zA-Z0-9_-]{1,160}$/.test(key)||['__proto__','prototype','constructor'].includes(key))fail();
        const rule=Object.prototype.hasOwnProperty.call(schema.properties||{},key)?schema.properties![key]:schema.additionalProperties;
        if(!rule)throw new Error(`Unsupported field: ${path}.${key}`);
        validateControl(child,rule,`${path}.${key}`);
      }
      break;
    }
    case 'array':
      if(!Array.isArray(value)||value.length>(schema.maxItems??100))return fail();
      value.forEach((v,i)=>validateControl(v,schema.items!,`${path}[${i}]`));break;
    case 'string':
      if(typeof value!=='string'||value.length>(schema.maxLength??4000)||value.length<(schema.minLength??0)
        ||(schema.pattern&&!new RegExp(schema.pattern).test(value)))fail();break;
    case 'integer':
      if(typeof value!=='number'||!Number.isSafeInteger(value)||value<(schema.minimum??0)||value>(schema.maximum??Number.MAX_SAFE_INTEGER))fail();break;
    case 'number':
      if(typeof value!=='number'||!Number.isFinite(value)||value<(schema.minimum??-Infinity)||value>(schema.maximum??Infinity))fail();break;
    case 'null':if(value!==null)fail();break;
    case 'boolean':if(typeof value!=='boolean')fail();break;
    default:fail();
  }
}
const episode=object({enabled:boolean,emailEnabled:boolean,customPrompt:string(20000)});
const recap=object({enabled:boolean,emailEnabled:boolean,deduplicate:boolean,customPrompt:string(20000),label:string(200),description:string(2000),
  isCustom:boolean,digestType:string(100),periodMode:choice('default','since_last_run'),schedule:object({hour:integer(0,23),days:array(integer(0,6),7)},['hour','days'])});
const selection:Schema={anyOf:[choice('all'),array(string(100))]};
const extras=object({weather:object({enabled:boolean,locations:selection,metrics:array(choice('sunshine','precipitation','wind','uv','waterTemp'),5)}),
  stocks:object({enabled:boolean,tickers:selection,timeframe:choice('1d','1w','ytd','5y'),timeframe2:{anyOf:[{type:'null'},choice('1d','1w','ytd','5y')]}})});
export const APPEARANCE_SCHEMA=object({theme:choice('standard','bloomberg','apple','swiss'),colorMode:choice('system','light','dark')});
export const USER_SETTINGS_SCHEMA=object({
  ...APPEARANCE_SCHEMA.properties,
  model_preferences:record(string(160)),custom_prompts:record(string(20000)),
  time_zone:{format:"iana-time-zone", anyOf:[string(128),{type:"null"}]},
  recaps:record(recap),recap_output_language:string(40),
  recap_source_filters:object({...Object.fromEntries(['rss','newsletters','youtube','podcasts','publications','agent_news','stories','unprocessed_youtube','unprocessed_podcasts','crawlers','polymarket','bookmarks','notes'].map(k=>[`include_${k}`,boolean])),include_x:choice('all','none','custom'),x_recap_feed_ids:array(uuid)}),
  youtube_episode_recap:episode,podcast_episode_recap:episode,
  podcast_stt:object({provider:choice('xai','gemini','openrouter'),model:string(160)}),
  tts:object({provider:choice('xai','gemini','openrouter'),model:string(160),voice:string(160),style:string(300)}),
  ai_fallback:object({gemini_paid_on_429:boolean,openrouter_on_429:boolean,openrouter_model:string(160)}),
  llm_caps:object(Object.fromEntries(['own_gemini_daily_tokens','own_gemini_daily_calls','own_openrouter_daily_tokens','own_openrouter_daily_calls','own_xai_daily_calls'].map(k=>[k,integer(0,1000000000)]))),
  top_stories_enabled:boolean,
  recap_extras:object({morning:extras,evening:extras}),
  weather:object({locations:array(object({id:string(100),city:string(200),lat:number(-90,90),lon:number(-180,180),waterTemp:object({type:choice('marine','alplakes'),lake:string(100)})},['id','city','lat','lon']),20)}),
  market_tickers:array(object({symbol:string(40),label:string(120)},['symbol','label']),50),
});
export const USER_SETTINGS_KEYS=Object.keys(USER_SETTINGS_SCHEMA.properties!);
/** Output projection: drop unknown nested fields, including legacy shared caps. */
export function projectSettings(value:unknown,schema:Schema=USER_SETTINGS_SCHEMA):unknown {
  if(schema.anyOf) {
    for(const candidate of schema.anyOf){try{validateControl(value,candidate);return projectSettings(value,candidate);}catch{/* ignore malformed legacy values */}}
    return null;
  }
  if(schema.type==='object') {
    if(!value||typeof value!=='object'||Array.isArray(value))return {};
    return Object.fromEntries(Object.entries(value).flatMap(([key,v])=>{
      if(['__proto__','prototype','constructor'].includes(key))return [];
      const rule=Object.prototype.hasOwnProperty.call(schema.properties||{},key)?schema.properties![key]:schema.additionalProperties;
      return rule?[[key,projectSettings(v,rule)]]:[];
    }));
  }
  if(schema.type==='array')return Array.isArray(value)?value.map(v=>projectSettings(v,schema.items!)):[];
  // A malformed stored scalar must never expose an unprojected nested object.
  return value !== null && typeof value === 'object' ? null : value;
}
