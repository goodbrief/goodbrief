// Fixed JSON Schema fragments shared by the interpreter and the exported schema.
const field = { $ref: "#/$defs/fieldName" };
const literal = { type: "string", minLength: 1, maxLength: 48 };
const locale = { enum: ["de-DE", "de-CH", "en-US", "fr-CH"] };
const currency = { type: "string", minLength: 3, maxLength: 3 };
const literals = { type: "array", minItems: 1, maxItems: 8, items: literal };

function params(properties: object, required = Object.keys(properties)) {
  return { type: "object", additionalProperties: false, properties, required };
}

export const classifiedParams = {
  parseMoneyParams: params({ field, locale, currency, symbols: literals, qualifiers: literals }, ["field", "locale", "currency"]),
  parseQuantityParams: params({ field, locale, unit: { enum: ["km", "PS", "kW", "squareMetres", "rooms"] }, words: literals }, ["field", "locale", "unit"]),
  postalAddressParams: params({ field, part: { enum: ["street", "postcode", "locality"] }, postcodeDigits: { type: "integer", minimum: 1, maximum: 10 } }),
  mapTokenParams: params({ field, table: { type: "array", minItems: 1, maxItems: 16, items: params({ from: literal, to: literal }) } }),
  specLineParams: params({ field, part: { enum: ["registration", "km", "powerPS", "powerKW", "fuel", "consumption", "co2", "emissionClass"] } }),
  monthYearParams: params({ field, prefix: literal, formats: { type: "array", minItems: 1, maxItems: 2,
    items: { enum: ["MM/YYYY", "M/YYYY"] } }, precision: { const: "month" } }, ["field", "precision"]),
  euroClassParams: params({ field }),
  titleTruncatedParams: params({ field }),
  moneyAmountParams: params({ field, currency }),
  datePartParams: params({ field, part: { const: "year" } }),
  bucketFloorParams: params({ field, size: { type: "number", minimum: 0.000001, maximum: Number.MAX_SAFE_INTEGER } }),
};

export const classifiedDerivations = Object.keys(classifiedParams).map(key => key.slice(0, -"Params".length));

export const observedChangeParams = params({ field, dateField: field, listingField: field });
