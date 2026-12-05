import { registry } from "./helpers/registry.js";
import { validateListing,validateSearchFields } from "./listing/validate.js";
import { sourceField } from "./identity.js";
import { prepareHelpers } from "./helpers/prepare.js";
import { child, invalid, safeName } from "./limits.js";
import { validateMatch } from "./match.js";
import { normalizeNetwork } from "./network.js";
import { checkShape } from "./schema.js";
import { validateHtml } from "./htmlValidation.js";
import { jsonPath } from "./selectors.js";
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
    if (["url", "urlList"].includes(f.type) && !def.network) invalid("/network", "URL fields require an allowed destination");
    if (f.fromInput && (def.kind !== "newsletter" || f.derive || f.type !== "text")) {
      invalid("/fields/" + i + "/fromInput", "envelope source requires a newsletter text field without a derivation");
    }
    names.add(f.name);
  });
  if (def.fields.filter(f => f.filterable).length > 8) invalid("/fields", "at most eight filterable fields");
  const listingField = def.identity.source && sourceField(def);
  if (def.identity.source) {
    if (def.identity.fields || def.identity.scope?.join(",") !== "owner,source") invalid("/identity/scope", "expected owner and source");
    const field = def.fields.find(f => f.name === listingField);
    if (!["text", "integer", "enum", "url"].includes(field.type)) invalid("/identity/source", "expected a scalar identifier");
    if (def.observationKey?.join(",") !== "source,messageId,cardIndex") invalid("/observationKey", "expected source, messageId and cardIndex");
  } else if (def.observationKey || def.identity.scope) invalid("/identity", "expected a source identity");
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
  validateSearchFields(def.view?.searchFields,def.fields,"/view/searchFields");
  if (def.view?.listing) validateListing(def.view.listing, def.fields);
  if (def.notApplicable && Object.values(def.notApplicable).flat().some(s => !s.trim() || /\p{Cc}/u.test(s)))
    invalid("/notApplicable", "expected nonempty literal markers");
  if (def.emptyResult?.when === "marker" && !def.emptyResult.marker.trim()) invalid("/emptyResult/marker", "expected literal text");
  if (def.publish?.titleField && !names.has(def.publish.titleField)) invalid("/publish/titleField", "unknown field");
  const { html, json, lines } = def.extract;
  const extracted = new Map(def.fields.filter(f => !f.derive && !f.fromInput).map(f => [f.name, f]));
  if (def.extract.expectedCount && (def.kind !== "newsletter" || !html)) {
    invalid("/extract/expectedCount", "expected an HTML newsletter");
  }
  if (def.extract.expectedCount?.zeroIsFailure === "whenLinksPresent" && !def.network)
    invalid("/network", "link evidence requires a network policy");
  if (html) validateHtml(html, extracted, listingField);
  else {
    const path = "/extract/" + (json ? "json" : "lines") + "/columns";
    const seen = new Set<string>();
    (json ?? lines).columns.forEach((column, i) => {
      if (!extracted.has(column.field) || seen.has(column.field)) invalid(path + "/" + i + "/field", "unknown or repeated field");
      seen.add(column.field);
    });
    if ([...extracted.keys()].some(name => name !== listingField && !seen.has(name))) invalid(path, "each extracted field needs one column");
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
