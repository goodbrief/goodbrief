import * as recap from "../recapModules/index.js";
import { bindingSchema, editionSchema, pronunciationSchema, moduleSchema, selectorSchema, type Schema } from "../recapModules/registry.js";
import { uuid as controlUuid, validateControl, type Schema as ControlSchema } from "./mcpControlSchema.js";
import type { McpScope, McpWritePermission } from "./mcpAuth.js";
import type { ToolDefinition } from "./mcpTools.js";

// The service validates configuration values, including nested predicates and owned feed IDs.
// The MCP envelope carries identifiers, version fences and optional preview/history parameters.
type Args = Record<string, unknown>;
type Run = (owner: string, args: Args, actor?: recap.Actor, scopes?: Set<string>) => unknown;
type AiActionsRequirement = boolean | ((args: Args) => boolean);
type Operation = { tool: ToolDefinition; run: Run; write: boolean; scopes: McpScope[]; aiActions?: AiActionsRequirement };
const operations = new Map<string, Operation>();
const editionId = { type: "string", minLength: 1, maxLength: 80 }; // UUID or saved edition key
const version = { type: "integer", minimum: 1 };
const obj = (properties: Record<string, Schema>, required: string[] = []): Schema =>
  ({ type: "object", properties, required, additionalProperties: false });
const edition = { edition_id: editionId };
const uuid = { type: "string", pattern: controlUuid.pattern, maxLength: controlUuid.maxLength };
const module = { module_id: uuid };
const predicateDefs = recap.listModuleTypes()[0].schema.$defs;

const editionAiFields = ["audio", "model", "schedule", "enabled", "email_enabled", "period_mode"] as const;

function hasEditionAiField(args: Args): boolean {
  return editionAiFields.some(field => Object.hasOwn(args, field) && args[field] !== undefined);
}

function hasModulePromptField(args: Args): boolean {
  if (Object.hasOwn(args, "prompt_snippet") && args.prompt_snippet !== undefined) return true;
  const ref = Object.hasOwn(args, "custom_ref") ? args.custom_ref : undefined;
  if (!ref || typeof ref !== "object" || Array.isArray(ref) || !Object.hasOwn(ref, "declarative")) return false;
  const declarative = (ref as { declarative?: unknown }).declarative;
  return Boolean(
    declarative && typeof declarative === "object" && !Array.isArray(declarative)
    && Object.hasOwn(declarative, "prompt_snippet")
    && (declarative as { prompt_snippet?: unknown }).prompt_snippet !== undefined,
  );
}

function register(
  name: string,
  write: boolean,
  description: string,
  schema: Schema,
  run: Run,
  options: { destructive?: boolean; scopes?: McpScope[]; aiActions?: AiActionsRequirement } = {},
) {
  const alias = name.replace(/^(\w+?)_recap_(.+)$/, "recap_$1_$2");
  const requiredScopes: McpScope[] = write ? [] : (options.scopes ?? ["settings:read"]);
  for (const spelling of [name, alias]) {
    operations.set(spelling, {
      run, write, scopes: requiredScopes, aiActions: write ? options.aiActions : undefined,
      tool: {
        name: spelling, title: spelling.replaceAll("_", " "), description, inputSchema: { ...schema },
        annotations: { readOnlyHint: !write, destructiveHint: Boolean(options.destructive), idempotentHint: !write, openWorldHint: false },
      },
    });
  }
}

register("list_recap_module_types", false, "List module kinds, renderers, schemas and limits. Custom entries describe declarative Custom and registered Custom code.", obj({}),
  () => ({ types: recap.listModuleTypes() }));
register(
  "get_recap_dictionary",
  false,
  "Read your effective versioned pronunciation dictionary (global database defaults merged with owner rows). Each entry carries token, spoken and category (currency, unit, term or handle). Edition audio.pronunciations override matching tokens.",
  obj({}),
  (owner) => recap.getDictionary(owner),
);
register(
  "update_recap_dictionary",
  true,
  "Replace your owner-wide pronunciation dictionary at its current version. Each entry requires token, spoken and category (currency, unit, term or handle). Requires settings and ai_actions.",
  obj({ entries: pronunciationSchema, expected_version: version }, ["entries", "expected_version"]),
  (owner, a, actor) => recap.updateDictionary(owner, a as Parameters<typeof recap.updateDictionary>[1], actor),
  { aiActions: true },
);
register("list_recap_editions", false, "List your configured recap editions.", obj({}),
  async owner => ({ editions: await recap.listEditions(owner) }));
register("get_recap_edition", false, "Read an edition by UUID or key, including audio formats, pronunciation overrides and current version.", obj(edition, ["edition_id"]),
  (owner, a) => recap.getEdition(owner, a.edition_id as string));
register("create_recap_edition", true, "Create an edition with a unique key and optional schedule and delivery settings. Setting audio, model, schedule, enabled, email_enabled or period_mode additionally requires ai_actions.", editionSchema,
  (owner, a, actor) => recap.createEdition(owner, a as unknown as recap.EditionInput, actor), { aiActions: hasEditionAiField });
register("update_recap_edition", true, "Patch supplied edition fields at the version returned by get_recap_edition. Changing audio, model, schedule, enabled, email_enabled or period_mode additionally requires ai_actions.",
  obj({ ...editionSchema.properties, ...edition, expected_version: version }, ["edition_id", "expected_version"]),
  (owner, { edition_id, expected_version, ...patch }, actor) => recap.updateEdition(owner, edition_id as string, patch, expected_version as number, actor), { aiActions: hasEditionAiField });
register("delete_recap_edition", true, "Remove an edition and its modules. Disable the final edition to pause it. The returned deletion revision can restore an edition.", obj(edition, ["edition_id"]),
  (owner, a, actor) => recap.deleteEdition(owner, a.edition_id as string, actor), { destructive: true });

register("list_recap_modules", false, "List modules in edition order, including their versions.", obj(edition, ["edition_id"]),
  async (owner, a) => ({ modules: await recap.listModules(owner, a.edition_id as string) }));
register("get_recap_module", false, "Read one module, including its binding, settings and current version.", obj(module, ["module_id"]),
  (owner, a) => recap.getModule(owner, a.module_id as string));
register("create_recap_module", true, "Add a module to an edition. Use list_recap_module_types for compatible renderers and kind-specific configuration. Setting prompt_snippet or custom_ref.declarative.prompt_snippet additionally requires ai_actions.",
  { ...obj({ ...edition, ...moduleSchema.properties }, ["edition_id", ...moduleSchema.required]), $defs: predicateDefs },
  (owner, { edition_id, ...input }, actor) => recap.createModule(owner, edition_id as string, input as unknown as recap.ModuleInput, actor),
  { aiActions: hasModulePromptField });
register("update_recap_module", true, "Patch supplied module fields, including widget_config, at the version returned by get_recap_module. Changing prompt_snippet or custom_ref.declarative.prompt_snippet additionally requires ai_actions.",
  { ...obj({ ...module, ...moduleSchema.properties, expected_version: version }, ["module_id", "expected_version"]), $defs: predicateDefs },
  (owner, { module_id, expected_version, ...patch }, actor) => recap.updateModule(owner, module_id as string, patch, expected_version as number, actor),
  { aiActions: hasModulePromptField });
register("reorder_recap_modules", true, "Save the complete ordered list of module IDs for one edition.",
  obj({ ...edition, ordered_ids: { type: "array", items: uuid, maxItems: recap.limits.modules, uniqueItems: true } }, ["edition_id", "ordered_ids"]),
  async (owner, a, actor) => ({ modules: await recap.reorderModules(owner, a.edition_id as string, a.ordered_ids as string[], actor) }));
register("set_recap_module_enabled", true, "Enable or disable one module and keep its configuration.",
  obj({ ...module, enabled: { type: "boolean" } }, ["module_id", "enabled"]),
  (owner, a, actor) => recap.setModuleEnabled(owner, a.module_id as string, a.enabled as boolean, actor));
register("delete_recap_module", true, "Remove a module. The returned revision can restore it.", obj(module, ["module_id"]),
  (owner, a, actor) => recap.deleteModule(owner, a.module_id as string, actor), { destructive: true });
register("bind_recap_module_inputs", true, "Replace the input binding with owned sources, filters and a claim policy.",
  { ...obj({ ...module, inputs: bindingSchema }, ["module_id", "inputs"]), $defs: predicateDefs },
  (owner, a, actor) => recap.bindInputs(owner, a.module_id as string, a.inputs as recap.InputBinding, actor));
register("set_recap_module_prompt", true, "Set a module's prompt snippet, or pass null to clear it. Requires settings and ai_actions permissions.",
  obj({ ...module, prompt_snippet: moduleSchema.properties.prompt_snippet }, ["module_id", "prompt_snippet"]),
  (owner, a, actor) => recap.setPromptSnippet(owner, a.module_id as string, a.prompt_snippet as string | null, actor), { aiActions: true });
register("set_recap_module_image_selector", true, "Replace the image selector on an images module. The mode must match the renderer.",
  { ...obj({ ...module, image_selector: selectorSchema }, ["module_id", "image_selector"]), $defs: predicateDefs },
  (owner, a, actor) => recap.setImageSelector(owner, a.module_id as string, a.image_selector as recap.ImageSelector, actor));

const windowSchema = obj({ start: { type: "string", maxLength: 100 }, end: { type: "string", maxLength: 100 } }, ["start", "end"]);
const draftSchema = obj({ edition: editionSchema, modules: { type: "array", items: moduleSchema, maxItems: recap.limits.modules } }, ["edition", "modules"]);
register("preview_recap_edition", false, "Compose a preview without generation, delivery or saving. Supply edition_id, a full draft, or both for a saved-to-draft diff. Optional window spans up to 31 days. Requires settings:read and articles:read; prior-recap deduplication also uses recaps:read.",
  { ...obj({ ...edition, window: windowSchema, draft: draftSchema }), $defs: predicateDefs },
  (owner, { edition_id, draft, window }, _actor, scopes) => {
    if (draft !== undefined && (!draft || typeof draft !== "object" || Array.isArray(draft) ||
      Object.keys(draft).some(key => key !== "edition" && key !== "modules"))) recap.invalid("Invalid edition draft");
    if (window !== undefined) {
      try { validateControl(window, windowSchema as ControlSchema); } catch { recap.invalid("Invalid preview window"); }
    }
    return recap.previewEdition(owner, (edition_id ?? "draft") as string, { draft, window } as recap.PreviewOptions, {
      includeDeduplication: Boolean(scopes?.has("recaps:read")),
      redactFeedDisplay: true,
    });
  }, { scopes: ["settings:read", "articles:read"] });
register("list_recap_revisions", false, "Read up to 25 revisions, newest first. Pass next_cursor to continue with the same filters.",
  obj({ edition_id: uuid, module_id: uuid, cursor: uuid }),
  (owner, a) => recap.listRevisions(owner, { editionId: a.edition_id as string, moduleId: a.module_id as string, cursor: a.cursor as string }));
register("rollback_recap_revision", true, "Restore the before state of a revision and record a new revision. Requires settings and ai_actions permissions.", obj({ revision_id: uuid }, ["revision_id"]),
  (owner, a, actor) => recap.rollback(owner, a.revision_id as string, actor), { aiActions: true });

export const recapReadTools = Array.from(operations.values()).filter(op => !op.write).map(op => ({ ...op.tool, scopes: op.scopes }));
export const recapWriteTools = Array.from(operations.values()).filter(op => op.write).map(op => ({ ...op.tool, permission: "settings" as const }));
export function isRecapTool(name: string) { return operations.has(name); }

export function missingRecapWritePermission(name: string, permissions: Set<string>, args?: Args): McpWritePermission | null {
  const op = operations.get(name);
  if (!op?.write) return null;
  if (!permissions.has("settings")) return "settings";
  if ((op.aiActions === true || (typeof op.aiActions === "function" && args !== undefined && op.aiActions(args)))
    && !permissions.has("ai_actions")) {
    return "ai_actions";
  }
  return null;
}

export function executeRecapTool(owner: string, scopes: Set<string>, permissions: Set<string>, name: string, args: Args, clientId?: string) {
  const { tool, run, write, scopes: requiredScopes } = operations.get(name)!;
  const missingPermission = missingRecapWritePermission(name, permissions, args);
  if (missingPermission) throw new Error(`Missing write permission: ${missingPermission}`);
  if (!write) {
    for (const required of requiredScopes) {
      if (!scopes.has(required)) throw new Error(`Missing OAuth scope: ${required}`);
    }
  }
  if (!owner || (write && !clientId)) recap.invalid("Authenticated recap context required");
  const schema = tool.inputSchema as Schema;
  if (Object.keys(args).some(key => !Object.hasOwn(schema.properties, key)) ||
    schema.required.some(key => !Object.hasOwn(args, key))) recap.invalid("Invalid recap fields");
  // Guard transport-only identifiers even for optional filters and draft preview.
  for (const key of ["edition_id", "module_id", "revision_id", "cursor"]) {
    if (Object.hasOwn(args, key)) {
      try { validateControl(args[key], schema.properties[key] as ControlSchema); } catch { recap.invalid("Invalid recap identifier"); }
    }
  }
  return run(owner, args, write ? `mcp:${clientId}` : undefined, scopes);
}
