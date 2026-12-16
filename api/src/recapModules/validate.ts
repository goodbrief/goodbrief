import { databaseText } from "../lib/controlCharacters.js";
import {
  defaultAudio,
  MAX_DISCUSSION_HOSTS,
  MIN_DISCUSSION_HOSTS,
  type EditionAudio,
  type Pronunciation,
} from "../recapAudio/config.js";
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
function validPronunciationToken(token: string, category: Pronunciation["category"]): boolean {
  if (token.trim() !== token || !databaseText(token)) return false;
  if (category === "currency") {
    return /^[\p{L}\p{Sc}._-]+$/u.test(token) && /[\p{L}\p{Sc}]/u.test(token);
  }
  if (category === "unit") {
    return (
      /^[\p{L}\d°µμ/_-]+$/u.test(token) &&
      /\p{L}/u.test(token) &&
      !/^\d+(?:[bBmMkKtT]|[bBmMtT][nN])$/.test(token)
    );
  }
  if (category === "handle") {
    return /^@[\p{L}\d_]+$/u.test(token) && /\p{L}/u.test(token);
  }
  return (
    /^[\p{L}\d.&_/–—-]+$/u.test(token) &&
    /\p{L}/u.test(token) &&
    !/^\d+(?:[bBmMkKtT]|[bBmMtT][nN])$/.test(token)
  );
}

export function validatePronunciations(entries: unknown): asserts entries is Pronunciation[] {
  checkWithPredicates(entries, pronunciationSchema);
  const seen = new Set<string>();
  for (const { token, spoken, category } of entries as Pronunciation[]) {
    if (
      seen.has(token) ||
      !validPronunciationToken(token, category) ||
      !/^[\p{L}][\p{L}\p{M} '’-]*$/u.test(spoken) ||
      spoken.trim() !== spoken ||
      !databaseText(spoken)
    ) {
      invalid("Use unique pronunciation tokens with valid categories and spoken words only");
    }
    seen.add(token);
  }
}

export function validateAudio(audio: unknown): asserts audio is EditionAudio {
  checkWithPredicates(audio, audioSchema);
  const { formats, pronunciations } = audio as EditionAudio;
  validatePronunciations(pronunciations);
  if (new Set(formats.map((f) => f.kind)).size !== formats.length) {
    invalid("Use one format of each kind");
  }
  for (const format of formats) {
    const isDiscussion = format.kind === "discussion";
    const hostNames = new Set(format.hosts.map((host) => host.name.trim().toLowerCase()));
    const validHostCount = isDiscussion
      ? format.enabled
        ? format.hosts.length >= MIN_DISCUSSION_HOSTS && format.hosts.length <= MAX_DISCUSSION_HOSTS
        : format.hosts.length === 0 ||
          (format.hosts.length >= MIN_DISCUSSION_HOSTS && format.hosts.length <= MAX_DISCUSSION_HOSTS)
      : format.hosts.length === 1;
    const validHosts =
      validHostCount &&
      hostNames.size === format.hosts.length &&
      format.hosts.every(
        (host) =>
          host.name.trim().length > 0 &&
          host.name === host.name.trim() &&
          host.role.trim().length > 0 &&
          (!isDiscussion || host.voice.length > 0),
      );
    const validPrompt = isDiscussion
      ? format.enabled
        ? format.prompt.trim().length > 0
        : format.prompt.length === 0 || format.prompt.trim().length > 0
      : format.coverage_target === 100 && format.prompt.length <= 300;
    const validOrder = format.section_order.every((name) => name.trim().length > 0 && name === name.trim());
    const validText = [
      format.prompt,
      ...format.section_order,
      ...format.hosts.flatMap((host) => [host.name, host.role]),
    ].every(databaseText);

    if (!validHosts || !validPrompt || !validOrder || !validText) {
      invalid("Check host names, roles, voices, prompt, section order and coverage");
    }
  }
}

export function validateEdition(value: unknown): Required<EditionInput> {
  checkWithPredicates(value, editionSchema);
  const input = value as EditionInput;
  if (input.audio !== undefined) validateAudio(input.audio);
  return {
    audio: defaultAudio(),
    enabled: true,
    schedule: null,
    email_enabled: false,
    period_mode: "default",
    deduplicate: false,
    model: null,
    ...input,
  };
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
