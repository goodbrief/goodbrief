import { MAX_DISCUSSION_HOSTS, PRONUNCIATION_CATEGORIES } from "../recapAudio/config.js";
import { feedTypes, imageSources, limits, placements, compatible as renderers, ops, type Kind } from "./types.js";
import { fields, recordPaths } from "./predicate.js";
import { customModuleTypes } from "./custom/registry.js";

export interface Schema {
  type?: string; enum?: readonly unknown[]; pattern?: string; maxLength?: number; minLength?: number;
  minimum?: number; maximum?: number; maxItems?: number; minItems?: number; uniqueItems?: boolean;
  properties?: Record<string, Schema>; required?: string[]; additionalProperties?: false;
  items?: Schema; anyOf?: Schema[]; $ref?: string; $defs?: Record<string,Schema>;
}
const str = (maxLength: number, minLength = 0): Schema => ({type:"string", minLength, maxLength});
const num = (minimum:number, maximum:number, type = "integer"): Schema => ({type,minimum,maximum});
const choice = (values:readonly unknown[]): Schema => ({enum:values});
const array = (items: Schema,maxItems:number,minItems=0,uniqueItems=false): Schema => ({type:"array",items,maxItems,minItems,uniqueItems});
const obj = (properties: Record<string,Schema>,required:string[]=[]): Schema => ({type:"object",properties,required,additionalProperties:false});
const nullable = (s:Schema):Schema => ({anyOf:[s,{type:"null"}]});
const bool = {type:"boolean"};
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ids = array({type:"string",pattern:"^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$"},500,0,true);
const slug = {type:"string",pattern:"^[a-z][a-z0-9_-]{0,79}$"};
const pred = {$ref:"#/$defs/predicate"};
const predicateSchema = {anyOf:[
  obj({all:array(pred,50,1)},["all"]),obj({any:array(pred,50,1)},["any"]),obj({not:pred},["not"]),
  obj({field:choice([...fields,...recordPaths.map(p=>"record."+p)]),op:choice(ops),value:{anyOf:[str(2048),{type:"number"},bool,{type:"null"},array({anyOf:[str(2048),{type:"number"},bool,{type:"null"}]},100)]}},["field","op"]),
]};
export const bindingSchema = obj({sources:obj({feed_ids:ids,exclude_feed_ids:ids,feed_types:array(choice(feedTypes),feedTypes.length,0,true),placement:choice(["topics","research"])}),
  claim:choice(["exclusive","shared"]),record_types:array(choice(["article","adapter_record","attachment"]),3,0,true),filter:pred,include_bound_feed_types:bool,require_summary:bool},["sources"]);
export const selectorSchema = obj({from:array(choice(imageSources),6,1,true),record_field:choice(recordPaths),host_allow:array({type:"string",maxLength:253,pattern:"^[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?$"},50,0,true),
  filter:pred,max_per_item:num(1,24),max_total:num(1,48),dedupe:choice(["url","none"]),caption_template:str(1000),mode:choice(["gallery","thumbnails"])},
  ["from","max_per_item","max_total","dedupe","mode"]);
export const scheduleSchema = obj({hour:num(0,23),days:array(num(0,6),7,0,true)},["hour","days"]);
export const pronunciationSchema = array(
  obj(
    {
      token: str(64, 1),
      spoken: str(120, 1),
      category: choice(PRONUNCIATION_CATEGORIES),
    },
    ["token", "spoken", "category"],
  ),
  256,
);
const hostSchema = obj({name:str(60,1),role:str(240,1),voice:{...str(160),pattern:"^[a-zA-Z0-9_-]*$"}},["name","role","voice"]);
const formatSchema = obj({
  kind:choice(["read_aloud","discussion"]),enabled:bool,prompt:str(8000),hosts:array(hostSchema,MAX_DISCUSSION_HOSTS,0),
  section_order:array(str(100,1),40,0,true),coverage_target:num(1,100),
},["kind","enabled","prompt","hosts","section_order","coverage_target"]);
export const audioSchema = obj({formats:array(formatSchema,2,2),pronunciations:pronunciationSchema},["formats","pronunciations"]);
export const editionSchema = obj({audio:audioSchema,key:slug,label:str(160,1),enabled:bool,schedule:nullable(scheduleSchema),email_enabled:bool,period_mode:choice(["default","since_last_run"]),deduplicate:bool,model:nullable(str(200,1))},["key","label"]);
const time = choice(["1d","1w","ytd","5y"]);
const selection = choice(["shared", "explicit"]);
export const weatherSchema = obj({selection,locations:array(obj({id:str(128,1),city:str(160,1),lat:num(-90,90,"number"),lon:num(-180,180,"number"),
  waterTemp:obj({type:choice(["marine","alplakes"]),lake:{type:"string",pattern:"^[a-zA-Z0-9_-]{1,100}$"}},["type"])},["id","city","lat","lon"]),50),
  forecastDays:num(1,7),metrics:array(choice(["sunshine","precipitation","wind","uv","waterTemp"]),5,0,true)},["locations"]);
export const marketSchema = obj({selection,tickers:array(obj({symbol:str(40,1),label:str(120),type:str(40),offHoursMode:choice(["auto","off","custom"]),futuresSymbol:str(40)},["symbol","label"]),50),timeframe:time,timeframe2:nullable(time)},["tickers"]);
const custom = {anyOf:[obj({registry_id:slug,version:num(1,2147483647)},["registry_id","version"]),
  obj({declarative:obj({filter:pred,selector:selectorSchema,template:str(20000,1),prompt_snippet:str(20000,1)})},["declarative"])]};
export const moduleSchema = obj({key:slug,title:str(160,1),emoji:nullable(str(32)),kind:choice(Object.keys(renderers)),renderer:choice(Object.values(renderers).flat()),
  enabled:bool,position:num(0,2147483647),placement:choice(placements),inputs:bindingSchema,prompt_snippet:nullable(str(limits.snippet)),
  always_include:bool,image_selector:nullable(selectorSchema),widget_config:nullable({anyOf:[weatherSchema,marketSchema]}),custom_ref:nullable(custom)},["key","title","kind","renderer"]);
export function moduleTypeCatalog() {
  return (Object.keys(renderers) as Kind[]).map(kind => ({kind,renderers:renderers[kind],limits,schema:{...moduleSchema,$defs:{predicate:predicateSchema},properties:{...moduleSchema.properties,
    kind:choice([kind]),renderer:choice(renderers[kind])}},...(kind==="custom"?{registry:customModuleTypes()}: {})}));
}
export type ModuleTypeInfo = ReturnType<typeof moduleTypeCatalog>[number];


export { limits, compatible } from "./types.js";
