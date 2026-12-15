import { databaseText } from "../lib/controlCharacters.js";
import { defaultAudio, type EditionAudio, type Pronunciation } from "../recapAudio/config.js";
import { marketWatchlistError } from "../lib/marketSettings.js";
import { validateTemplate } from "./template.js";
import { validateControl, uuid, type Schema as ControlSchema } from "../lib/mcpControlSchema.js";
import { audioSchema, pronunciationSchema, compatible, editionSchema, moduleSchema, selectorSchema, weatherSchema, marketSchema, type Schema } from "./registry.js";
import { allowedRecordPath, validatePredicate } from "./predicate.js";
import { invalid, kinds, type Actor, type EditionInput, type ModuleInput, type ImageSelector, type WidgetConfig } from "./types.js";

export function check(value:unknown,schema:ControlSchema) {
  try { validateControl(value,schema); } catch { invalid("Invalid or unsupported recap setting"); }
}
export function checkId(value:unknown) { check(value,uuid); }
export function checkActor(value:unknown):asserts value is Actor {
  if(typeof value!=="string"||! /^(?:ui|migration|rollback|mcp:[A-Za-z0-9._:-]{1,150})$/.test(value)) invalid("Invalid revision actor");
}
export function validatePronunciations(entries: unknown): asserts entries is Pronunciation[] {
  checkWithPredicates(entries, pronunciationSchema);
  const seen = new Set<string>();
  for (const {token, spoken} of entries as Pronunciation[]) {
    if (seen.has(token) || /^(?:[$£€₹]\d|\d+(?:[bBmMkKtT]|[bBmMtT][nN])$)/.test(token) || !/^[\p{L}\d@.$€£₹&_/–—-]+$/u.test(token) || !/[\p{L}$€£₹]/u.test(token) ||
        !/^[\p{L}][\p{L}\p{M} '’-]*$/u.test(spoken) || spoken.trim() !== spoken)
      invalid("Use unique pronunciation tokens and spoken words only");
    seen.add(token);
  }
}
export function validateAudio(audio: unknown): asserts audio is EditionAudio {
  checkWithPredicates(audio, audioSchema);
  const {formats, pronunciations} = audio as EditionAudio;
  validatePronunciations(pronunciations);
  if (new Set(formats.map(f => f.kind)).size !== formats.length) invalid("Use one format of each kind");
  for (const f of formats) {
    const discussion = f.kind === "discussion";
    if (f.hosts.length !== (discussion ? 3 : 1) || new Set(f.hosts.map(h => h.name.trim().toLowerCase())).size !== f.hosts.length ||
        f.hosts.some(h => !h.name.trim() || h.name !== h.name.trim() || !h.role.trim() || (discussion && !h.voice)) ||
        (discussion ? !f.prompt.trim() : f.coverage_target !== 100 || f.prompt.length > 300) ||
        f.section_order.some(s => !s.trim() || s !== s.trim()) || ![f.prompt,...f.section_order,...f.hosts.flatMap(h=>[h.name,h.role])].every(databaseText))
      invalid("Check host names, roles, voices, prompt, section order and coverage");
  }
}
export function validateEdition(value:unknown):Required<EditionInput> {
  checkWithPredicates(value,editionSchema);
  const input = value as EditionInput;
  if (input.audio !== undefined) validateAudio(input.audio);
  return {audio:defaultAudio(input.key,input.label,input.schedule),enabled:true,schedule:null,email_enabled:false,period_mode:"default",deduplicate:false,model:null,...value as EditionInput};
}
function validateSelector(selector: ImageSelector, renderer?: string) {
  checkWithPredicates(selector, selectorSchema);
  if (renderer && renderer !== (selector.mode === "gallery" ? "image_gallery" : "image_thumbnails")) invalid("Image selector must match renderer");
  if (selector.from.includes("record_field") && !allowedRecordPath(selector.record_field)) invalid("Invalid image source");
  if (selector.caption_template?.replace(/{{(?:caption|alt|title|source)}}/g, "").match(/[{}]/)) invalid("Unsupported caption field");
  return selector;
}

// Persisted JSON can predate write validation. Check it before composing claims or fetching images.
export function validateModuleSelector(module: ModuleInput) {
  if (module.kind === "images") return validateSelector(module.image_selector, module.renderer);
  if (module.kind === "custom" && module.custom_ref && "declarative" in module.custom_ref) {
    const value = module.custom_ref.declarative.selector;
    if (value !== undefined) return validateSelector(value);
  }
}

export function validateWidgetConfig(renderer: string, config: WidgetConfig) {
  checkWithPredicates(config, renderer === "weather" ? weatherSchema : marketSchema);
  if (renderer === "markets" && marketWatchlistError(config)) invalid("Invalid market watchlist");
}
// Validate recursive predicate slots independently with one bounded traversal.
function checkWithPredicates(value:unknown,schema:Schema) {
  if(!schema || typeof schema!=="object") invalid("Invalid schema");
  if("$ref" in schema){validatePredicate(value);return;}
  if(schema.anyOf) {
    for(const option of schema.anyOf){try{checkWithPredicates(value,option);return;}catch{/* another closed variant */}}
    invalid("Invalid recap configuration");
  }
  if(schema.type==="object" && value && typeof value==="object" && !Array.isArray(value)){
    const keys=Object.keys(value);
    if(keys.some(k=>!Object.hasOwn(schema.properties??{},k))||schema.required?.some(k=>!Object.hasOwn(value,k))) invalid("Invalid recap fields");
    for(const k of keys)checkWithPredicates(value[k],schema.properties[k]);
  }else if(schema.enum){
    if(!schema.enum.includes(value))invalid("Unsupported recap value");
  }else if(schema.type==="array"){
    if(!Array.isArray(value)||value.length>(schema.maxItems??100)||value.length<(schema.minItems??0)||
      schema.uniqueItems&&new Set(value).size!==value.length)invalid("Invalid recap list");
    for(const v of value)checkWithPredicates(v,schema.items);
  }else check(value,schema as ControlSchema);
}
export function validateModule(value:unknown):Required<ModuleInput> {
  const m=value as ModuleInput;
  if(!m||!kinds.includes(m.kind)||!compatible[m.kind].includes(m.renderer))invalid("Invalid module kind or renderer");
  checkWithPredicates(value,moduleSchema);
  validateModuleSelector(m);
  if(m.kind!=="data_widget"&&m.widget_config || m.kind!=="images"&&m.image_selector || m.kind!=="custom"&&m.custom_ref)invalid("Unexpected configuration for module kind");
  if(m.kind==="data_widget")validateWidgetConfig(m.renderer,m.widget_config);
  if(m.kind==="custom"){
    if(!m.custom_ref)invalid("Missing custom module");
    if("declarative" in m.custom_ref){
      const d=m.custom_ref.declarative;
      if(!(d.template||d.prompt_snippet||m.prompt_snippet))invalid("Missing custom output");
      if(d.template) validateTemplate(d.template);
    }
  }
  return {emoji:null,enabled:true,position:0,placement:"body",prompt_snippet:null,always_include:false,
    image_selector:null,widget_config:null,custom_ref:null,...m,inputs:{...m.inputs,sources:m.inputs?.sources??{},claim:m.inputs?.claim??"shared"}};
}
