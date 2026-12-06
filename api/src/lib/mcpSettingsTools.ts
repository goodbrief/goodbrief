import { object, validateControl } from "./mcpControlSchema.js";
import { settingsPatchSchema, type SettingsGroup } from "./settingsFields.js";
import { readPreferenceFields } from "./preferenceFields.js";
import { queryOne } from "./mcpReadDb.js";
import { SECRET_KEY_FIELDS } from "./keySettings.js";
import { DEFAULT_MODEL_PREFERENCES } from "./aiModels.js";
import { DEFAULT_FEATURE_PROMPTS } from "./featurePrompts.js";
import { DEFAULT_PROMPTS } from "./prompts.js";
import type { ToolDefinition } from "./mcpTools.js";

const aliases = new Map(Object.entries({
  list_feeds:"source_list", add_feed:"source_add", update_feed:"source_update",
  get_source_health:"source_get_health", update_source_health_settings:"source_update_health",
  apply_source_health_decisions:"source_apply_health_decisions", list_audio_voices:"recap_list_audio_voices",
  list_user_notifications:"delivery_list_notifications", update_appearance:"reading_update_appearance",
  update_display_name:"account_update_display_name", get_user_settings:"settings_get", update_user_settings:"settings_update",
}));
const handlers = new Map([...aliases].map(([name, alias]) => [alias,name]));
export const settingsHandler = (name: string) => handlers.get(name) ?? name;
export function discoverSettingsAliases(tool: ToolDefinition): ToolDefinition[] {
  const replacement = aliases.get(tool.name);
  if (!replacement) return [tool];
  return [{...tool, description:tool.description + ' Deprecated for one release. Use ' + replacement + '.',
    _meta:{...tool._meta, deprecated:true, replacement}}, {...tool,name:replacement,title:replacement.replaceAll("_"," ")}];
}

const groups: [string,SettingsGroup,boolean?][] = [
  ["recap_update_weather","weather"], ["recap_update_watchlist","watchlist"],
  ["reading_update_navigation","navigation"], ["delivery_update_recap_email","email",true],
  ["model_update_preferences","preferences",true], ["model_update_caps","caps",true],
  ["model_update_prompts","prompts",true], ["model_update_fallbacks","fallbacks",true],
  ["account_update_profile","profile"], ["source_update_processing","processing",true],
  ["source_update_inbox","inbox"], ["reading_update_history","history"],
];
export const settingsWrites = groups.map(([name, group, ai]) => ({
  name, group, ai, schema: settingsPatchSchema(group),
  description: (group === "email" ? "Update episode brief delivery. Use update_recap_edition for recurring recap email. " : "") + `Patch the supplied ${group} fields for your account. Pass the version from the settings read. A conflict requires a fresh read.`,
}));
const reads = new Map<string,SettingsGroup>([
  ["recap_get_weather","weather"],["recap_get_watchlist","watchlist"],["reading_get_navigation","navigation"],
  ["delivery_get_settings","email"],["model_get_settings","models"],["account_get_profile","profile"],
  ["source_get_processing","processing"],["source_get_inbox","inbox"],["reading_get_history","history"],
]);
export const settingReads: ToolDefinition[] = [...reads.keys(),"connection_get_provider_status"].map(name => ({
  name,title:name.replaceAll("_"," "),description: name === "connection_get_provider_status"
    ? "Read configured provider presence as booleans with explicit settings:read consent. No credential values or account identifiers."
    : "Read your saved " + reads.get(name) + " settings and the version for field updates.",
  inputSchema:object({}), annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
}));
export async function executeSettingsRead(owner: string, name: string, args: Record<string,unknown>, scopes:Set<string>) {
  if (!scopes.has("settings:read")) throw new Error("Missing OAuth scope: settings:read");
  validateControl(args,object({}));
  if (name === "connection_get_provider_status") {
    const row = await queryOne(`SELECT jsonb_object_agg(provider,CASE WHEN provider='newsletter' THEN COALESCE(
      jsonb_typeof(preferences#>'{newsletter_config,resend_api_key}')='string' AND preferences#>>'{newsletter_config,resend_api_key}'<>'',false)
      ELSE COALESCE(jsonb_typeof(preferences->'api_keys'->provider)='string' AND preferences->'api_keys'->>provider<>'',false) END) AS providers
      FROM profiles CROSS JOIN unnest($2::text[]) provider WHERE user_id=$1 GROUP BY user_id`, [owner,[...SECRET_KEY_FIELDS,"newsletter"]]);
    return {providers:row?.providers ?? {}};
  }
  const group = reads.get(name);
  if (!group) throw new Error("Unknown settings tool");
  const result = await readPreferenceFields(owner,group);
  if (group === "email") {
    const health = await queryOne("SELECT cadence FROM source_health_settings WHERE user_id=$1",[owner]);
    return {...result,cadence:health?.cadence ?? "quarterly"};
  }
  if (group === "models") return {...result,defaults:{models:DEFAULT_MODEL_PREFERENCES,prompts:DEFAULT_FEATURE_PROMPTS,recap_prompts:DEFAULT_PROMPTS}};
  if (group === "profile") {
    const profile = await queryOne("SELECT display_name FROM profiles WHERE user_id=$1",[owner]);
    return {...result,display_name:profile?.display_name};
  }
  return result;
}
