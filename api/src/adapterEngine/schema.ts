// This interpreter supports only the keywords in the checked-in schema.
// Patterns and schemas are never supplied by a definition.
import { isProxy } from "node:util/types";
import schema from "./definitionSchema.js";
import { child, invalid, safeName } from "./limits.js";

type Schema = boolean | {
  $ref?: string; type?: string; enum?: unknown[]; const?: unknown;
  minLength?: number; maxLength?: number; minimum?: number; maximum?: number;
  minItems?: number; maxItems?: number; items?: Schema;
  minProperties?: number; maxProperties?: number; properties?: Record<string, Schema>;
  required?: string[]; additionalProperties?: boolean;
  allOf?: { if: { properties: Record<string, { enum?: unknown[]; const?: unknown }> }; then: Schema }[];
  anyOf?: Schema[];
  oneOf?: { required: string[] }[];
};

// Also used on JSON bodies. Bound the tree before evaluating selectors or reading
// properties. A caller passing a JS object cannot smuggle in accessors or hooks.
export function checkJson(root: unknown, pointer: string, maxDepth: number, maxNodes: number, maxString: number) {
  let nodes = 0;
  const ancestors = new Set<object>();
  function visit(value: unknown, path: string, depth: number) {
    if (++nodes > maxNodes || depth > maxDepth) invalid(path, "JSON tree limit exceeded");
    if (value === null || typeof value === "boolean" || Number.isFinite(value)) return;
    if (typeof value === "string") {
      if (value.length > maxString) invalid(path, "string too long");
      return;
    }
    if (typeof value !== "object" || isProxy(value) || ancestors.has(value)) invalid(path, "expected JSON data");
    const array = Array.isArray(value);
    const proto = Object.getPrototypeOf(value);
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) invalid(path, "expected JSON data");
    if (array && value.length > maxNodes) invalid(path, "array too long");
    const keys = Reflect.ownKeys(value);
    if (keys.length > maxNodes || (array && keys.length !== value.length + 1)) invalid(path, "invalid JSON collection");
    ancestors.add(value);
    for (const key of keys) {
      if (array && key === "length") continue;
      if (typeof key !== "string") invalid(path, "expected string key");
      const p = child(path, key);
      if (key.length > 128 || !safeName(key)) invalid(p, "invalid key");
      if (array && (!/^(?:0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)) invalid(p, "invalid array index");
      const desc = Object.getOwnPropertyDescriptor(value, key)!;
      if (!desc.enumerable || !Object.prototype.hasOwnProperty.call(desc, "value")) invalid(p, "expected JSON property");
      visit(desc.value, p, depth + 1);
    }
    ancestors.delete(value);
  }
  visit(root, pointer, 0);
}

function apply(rule: Schema, value: unknown, path: string): void {
  if (rule === false) invalid(path, "property not allowed here");
  if (rule === true) return;
  if (rule.anyOf) {
    const errors: unknown[] = [];
    for (const alternative of rule.anyOf) {
      try { apply(alternative, value, path); return; } catch (error) { errors.push(error); }
    }
    throw errors[0];
  }
  if (rule.$ref) apply(schema.$defs[rule.$ref.slice("#/$defs/".length)], value, path);
  if ((Object.prototype.hasOwnProperty.call(rule, "const") && value !== rule.const) || (rule.enum && !rule.enum.includes(value))) {
    invalid(path, "unsupported value");
  }
  switch (rule.type) {
    case "string": {
      if (typeof value !== "string") invalid(path, "expected string");
      const length = Array.from(value).length;
      if (length < rule.minLength || length > rule.maxLength) invalid(path, "invalid string length");
      break;
    }
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value) || value < rule.minimum || value > rule.maximum)
        invalid(path, "number outside limits");
      break;
    case "integer":
      if (!Number.isSafeInteger(value) || Number(value) < rule.minimum || Number(value) > rule.maximum) invalid(path, "integer outside limits");
      break;
    case "boolean":
      if (typeof value !== "boolean") invalid(path, "expected boolean");
      break;
    case "array":
      if (!Array.isArray(value) || value.length < rule.minItems || value.length > rule.maxItems) invalid(path, "invalid array size");
      value.forEach((entry, i) => apply(rule.items, entry, child(path, i)));
      break;
    case "object":
      if (value === null || typeof value !== "object" || Array.isArray(value)) invalid(path, "expected object");
      break;
  }
  if (rule.properties || rule.required) {
    const keys = Object.keys(value);
    for (const key of rule.required ?? []) {
      if (!Object.prototype.hasOwnProperty.call(value as object, key)) invalid(child(path, key), "required");
    }
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(rule.properties ?? {}, key)) apply(rule.properties[key], value[key], child(path, key));
      else if (rule.additionalProperties === false) invalid(child(path, key), "unknown property");
    }
    if (keys.length < rule.minProperties || keys.length > rule.maxProperties) invalid(path, "invalid property count");
  }
  if (rule.oneOf && rule.oneOf.filter(choice => choice.required.every(key => Object.prototype.hasOwnProperty.call(value as object, key))).length !== 1) {
    invalid(path, "expected exactly one alternative");
  }
  for (const condition of rule.allOf ?? []) {
    const matches = Object.entries(condition.if.properties).every(([key, test]) =>
      test.enum ? test.enum.includes(value[key]) : value[key] === test.const);
    if (matches) apply(condition.then, value, path);
  }
}

export function checkShape(value: unknown, part?: "network" | "resolveRedirectsParams", path = part ? "/" + part : "") {
  checkJson(value, path, 12, 8192, 4096);
  apply(part ? schema.$defs[part] : schema, value, path);
}
