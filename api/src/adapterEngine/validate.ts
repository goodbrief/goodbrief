import { registry } from "./helpers/registry.js";
import { validateListing } from "./listing/validate.js";
import { prepareHelpers } from "./helpers/prepare.js";
import { child, invalid, safeName } from "./limits.js";
import { validateMatch } from "./match.js";
import { normalizeNetwork } from "./network.js";
import { checkShape } from "./schema.js";
import { jsonPath, parseSelector } from "./selectors.js";
import type { Definition, Field } from "./types.js";

function validateField(f: Field, path: string) {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(f.name) || !safeName(f.name)) invalid(path + "/name", "invalid field name");
  if (f.locale && !["number", "integer", "money"].includes(f.type)) invalid(path + "/locale", "requires a numeric field");
  if (f.format && f.type !== "text") invalid(path + "/format", "requires a text field");
  if ((f.type === "enum") !== !!f.values || (f.values && new Set(f.values).size !== f.values.length)) {
    invalid(path + "/values", "expected unique choices on an enum field only");
  }
  if ((f.type === "money") !== !!f.currency || (f.currency && !/^[A-Z]{3}$/.test(f.currency))) {
    invalid(path + "/currency", "expected a three-letter currency on a money field only");
  }
}

function checkedDefinition(value: unknown): Definition {
  checkShape(value);
  const def = value as Definition;
  if (def.kind === "editorialDefaults") return def;
  validateMatch(def.match, def.kind);
  if (def.resolveLinks) registry.resolveRedirects.compile(def.resolveLinks.params, "/resolveLinks/params", def.network);
  else if (def.network) normalizeNetwork(def.network);
  const names = new Set<string>();
  def.fields.forEach((f, i) => {
    validateField(f, "/fields/" + i);
    if (names.has(f.name)) invalid("/fields/" + i + "/name", "duplicate field");
    if (f.type === "url" && !def.network) invalid("/network", "URL fields require an allowed destination");
    names.add(f.name);
  });
  function references(fields: string[], pointer: string) {
    const seen = new Set<string>();
    fields.forEach((name, i) => {
      if (!names.has(name) || seen.has(name)) invalid(child(pointer, i), "unknown or repeated field");
      seen.add(name);
    });
  }
  for (const key of ["identity", "diff", "library", "view"] as const) {
    if (def[key]?.fields) references(def[key].fields, "/" + key + "/fields");
  }
  if (def.view?.listing) validateListing(def.view.listing, def.fields);
  if (def.publish && !names.has(def.publish.titleField)) invalid("/publish/titleField", "unknown field");
  const { html, json, lines } = def.extract;
  const format = html ? "html" : json ? "json" : "lines";
  const cols = (html ?? json ?? lines).columns;
  const extracted = new Set(def.fields.filter(field => !field.derive).map(field => field.name));
  const seen = new Set<string>();
  cols.forEach((column, i) => {
    if (!extracted.has(column.field) || seen.has(column.field)) invalid(`/extract/${format}/columns/${i}/field`, "unknown or repeated field");
    seen.add(column.field);
  });
  if (seen.size !== extracted.size) invalid(`/extract/${format}/columns`, "each extracted field needs one column");
  if (html) {
    parseSelector(html.items, "/extract/html/items");
    html.columns.forEach((c, i) => {
      if (c.selector) parseSelector(c.selector, `/extract/html/columns/${i}/selector`);
      if (c.attribute && !/^[a-zA-Z][\w-]*$/.test(c.attribute)) invalid(`/extract/html/columns/${i}/attribute`, "invalid attribute name");
    });
  }
  if (json) {
    jsonPath(json.items, "/extract/json/items", true);
    json.columns.forEach((c, i) => jsonPath(c.path, `/extract/json/columns/${i}/path`, false));
  }
  if (lines && /[\p{Cc}]/u.test(lines.delimiter)) invalid("/extract/lines/delimiter", "invalid literal delimiter");
  return def;
}

export function prepareDefinition(value: unknown) {
  const def = checkedDefinition(value);
  return { def, ...prepareHelpers(def) };
}

export function validateDefinition(value: unknown): Definition {
  return prepareDefinition(value).def;
}
