import { trackerField } from "./embeddedDestination.js";
import { coerce } from "./coerce.js";
import { normalizeNetwork } from "./network.js";
import { sourceField } from "./identity.js";
import type { Definition, Field, Value } from "./types.js";

export type RecordFields = Record<string, Value>;
export const valueColumns = {
  money: "value_num", number: "value_num", integer: "value_num", date: "value_date",
  boolean: "value_bool", url: "value_text", text: "value_text", enum: "value_text",
  month: "value_text", textList: "value_text", urlList: "value_text",
} as const;

// Used for writes and query operands. Storage accepts only canonical typed values.
export function checkedValue(field: Field, raw: unknown, policy?: ReturnType<typeof normalizeNetwork>, tracker?: ReturnType<typeof trackerField>): Value {
  // Extraction limits the original input. A normalized absolute URL may be longer.
  const canonical = field.type === "url" || field.type === "urlList" ? { ...field, maxLength: undefined } : field;
  const value = coerce(canonical, raw, policy, undefined, true, tracker);
  if (value !== undefined) {
    if (Array.isArray(value) && Array.isArray(raw) && value.every((item, i) => item === raw[i])) return value;
    if (field.type === "money" && typeof raw === "object") return value;
    if (value === raw) return value;
  }
  throw new Error("Invalid typed field " + field.name);
}

export function slotValue(field: Field, value: Value) {
  if (Array.isArray(value)) return JSON.stringify(value);
  if (typeof value === "object") return value.amount;
  // ISO year zero is PostgreSQL's 1 BC. Keep the original ISO date in the snapshot.
  if (field.type === "date" && typeof value === "string" && value.startsWith("0000-")) return "0001" + value.slice(4) + " BC";
  return value;
}

export function typedFields(definition: Definition) {
  const declared = new Map(definition.fields.map(field => [field.name, field]));
  const policy = definition.network && normalizeNetwork(definition.network);
  const tracker = trackerField(definition);
  const pendingField = definition.identity.source && sourceField(definition);
  return (fields: RecordFields, optionalIdentity: string[] = []) => {
    if (definition.fields.some(f => f.required && f.name !== pendingField && !optionalIdentity.includes(f.name) && !Object.hasOwn(fields, f.name))) throw new Error("Missing required field");
    return Object.entries(fields).map(([name, raw]) => {
      const field = declared.get(name);
      if (!field) throw new Error("Unknown record field");
      const value = checkedValue(field, raw, policy, tracker);
      const money = typeof value === "object" && !Array.isArray(value) ? value : undefined;
      return { field_name: name, filterable: field.filterable === true, [valueColumns[field.type]]: slotValue(field, value),
        currency: money?.currency, qualifier: money?.qualifier };
    });
  };
}
