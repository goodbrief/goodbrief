import { classifiedDerivations, classifiedParams, observedChangeParams } from "./helpers/classifiedsSchema.js";
import { expectedCountSchema, htmlSchema } from "./layoutSchema.js";

// Closed JSON Schema (draft 2020-12) for adapter definitions. Kept as a TypeScript module so
// it ships with the compiled API; images copy only TypeScript sources.
import { listingSchema, periodProperties } from "./listing/schema.js";
import { timeWindows } from "./listing/types.js";

const markers = { type: "array", minItems: 1, maxItems: 8, items: { type: "string", minLength: 1, maxLength: 128 } };
const definitionSchema = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "Offline adapter definition",
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "schemaVersion": {"const": 1},
    "name": {"type": "string", "minLength": 1, "maxLength": 80},
    "kind": {"enum": ["newsletter", "crawler", "editorialDefaults"]},
    "match": true,
    "fields": {"type": "array", "minItems": 1, "maxItems": 64, "items": {"$ref": "#/$defs/field"}},
    "extract": {"$ref": "#/$defs/extract"},
    "identity": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "fields": {"type": "array", "minItems": 1, "maxItems": 64, "items": {"$ref": "#/$defs/fieldName"}},
        "source": {"type": "string", "minLength": 1, "maxLength": 256},
        "scope": {"type": "array", "minItems": 2, "maxItems": 2, "items": {"enum": ["owner", "source"]}}
      },
      "oneOf": [{"required": ["fields"]}, {"required": ["source", "scope"]}]
    },
    "observationKey": {"type": "array", "minItems": 3, "maxItems": 3, "items": {"enum": ["source","messageId","cardIndex"]}},
    "diff": {"$ref": "#/$defs/projection"},
    "publish": {
      "type": "object",
      "additionalProperties": false,
      "minProperties": 1,
      "properties": {"titleField": {"$ref": "#/$defs/fieldName"}, "mode": {"enum": ["items", "issue"]}}
    },
    "notApplicable": {
      "type": "object", "additionalProperties": false, "minProperties": 1,
      "properties": {"subject": markers, "body": markers}
    },
    "emptyResult": {
      "type": "object",
      "additionalProperties": false,
      "properties": {"when": {"enum": ["noItems", "marker"]}, "marker": {"type": "string", "minLength": 1, "maxLength": 256}},
      "required": ["when"],
      "allOf": [
        {"if": {"properties": {"when": {"const": "marker"}}}, "then": {"required": ["marker"]}},
        {"if": {"properties": {"when": {"const": "noItems"}}}, "then": {"properties": {"marker": false}}}
      ]
    },
    "library": {"$ref": "#/$defs/projection"},
    "view": {"$ref": "#/$defs/view"},
    "prompts": {
      "type": "object",
      "additionalProperties": false,
      "properties": {"instruction": {"type": "string", "minLength": 1, "maxLength": 2048}},
      "required": ["instruction"]
    },
    "network": {"$ref": "#/$defs/network"},
    "resolveLinks": {
      "$ref": "#/$defs/helper",
      "properties": {"helper": {"const": "resolveRedirects"}}
    }
  },
  "required": ["schemaVersion", "kind", "name"],
  "allOf": [
    {
      "if": {"properties": {"kind": {"enum": ["newsletter", "crawler"]}}},
      "then": {"required": ["match", "fields", "extract", "identity"]}
    },
    {
      "if": {"properties": {"kind": {"const": "editorialDefaults"}}},
      "then": {
        "required": ["prompts"],
        "properties": {
          "match": false,
          "fields": false,
          "extract": false,
          "identity": false,
          "observationKey": false,
          "diff": false,
          "publish": false,
          "emptyResult": false,
          "notApplicable": false,
          "library": false,
          "view": false,
          "network": false,
          "resolveLinks": false
        }
      }
    },
    {
      "if": {"properties": {"kind": {"const": "newsletter"}}},
      "then": {"properties": {"match": {"$ref": "#/$defs/newsletterMatch"}}}
    },
    {
      "if": {"properties": {"kind": {"const": "crawler"}}},
      "then": {"properties": {"match": {"$ref": "#/$defs/crawlerMatch"}, "notApplicable": false}}
    }
  ],
  "$defs": {
    ...classifiedParams,
    observedChangeParams,
    "fieldName": {"type": "string", "minLength": 1, "maxLength": 48},
    "derivation": {
      "$ref": "#/$defs/helper",
      "properties": {"helper": {"enum": ["ratio", "normalizeText", "mapLabel", ...classifiedDerivations]}}
    },
    "predicate": {"$ref": "#/$defs/helper", "properties": {"helper": {"enum": ["plausibleRange", "inTimeWindow"]}}},
    "selection": {
      "$ref": "#/$defs/helper",
      "properties": {"helper": {"enum": ["dedupByFields", "plausibleRange", "inTimeWindow", "percentileClip"]}}
    },
    "viewStep": {
      "$ref": "#/$defs/helper",
      "properties": {
        "helper": {
          "enum": [
            "dedupByFields",
            "plausibleRange",
            "inTimeWindow",
            "minGroupSize",
            "median",
            "mean",
            "min",
            "max",
            "count",
            "percentileClip",
            "histogram",
            "groupByPeriod",
            "groupByField",
            "observedChange",
            "trendDirection"
          ]
        }
      }
    },
    "helper": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "helper": {
          "enum": [
            "resolveRedirects",
            ...classifiedDerivations,
            "ratio",
            "normalizeText",
            "mapLabel",
            "dedupByFields",
            "plausibleRange",
            "inTimeWindow",
            "minGroupSize",
            "median",
            "mean",
            "min",
            "max",
            "count",
            "percentileClip",
            "histogram",
            "groupByPeriod",
            "groupByField",
            "observedChange",
            "trendDirection"
          ]
        },
        "params": true
      },
      "required": ["helper", "params"],
      "allOf": [
        ...[...classifiedDerivations, "observedChange"].map(helper => ({
          if: { properties: { helper: { const: helper } } },
          then: { properties: { params: { $ref: "#/$defs/" + helper + "Params" } } },
        })),
        {
          "if": {"properties": {"helper": {"const": "resolveRedirects"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/resolveRedirectsParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "ratio"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/ratioParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "normalizeText"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/normalizeTextParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "mapLabel"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/mapLabelParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "dedupByFields"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/dedupByFieldsParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "plausibleRange"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/plausibleRangeParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "inTimeWindow"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/inTimeWindowParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "minGroupSize"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/minGroupSizeParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "median"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/medianParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "mean"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/meanParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "min"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/minParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "max"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/maxParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "count"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/countParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "percentileClip"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/percentileClipParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "histogram"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/histogramParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "groupByPeriod"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/groupByPeriodParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "groupByField"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/groupByFieldParams"}}}
        },
        {
          "if": {"properties": {"helper": {"const": "trendDirection"}}},
          "then": {"properties": {"params": {"$ref": "#/$defs/trendDirectionParams"}}}
        }
      ]
    },
    "resolveRedirectsParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "allowedHosts": {"type": "array", "minItems": 1, "maxItems": 16,
          "items": {"type": "string", "minLength": 1, "maxLength": 253}},
        "forbiddenPathPatterns": {"type": "array", "maxItems": 32,
          "items": {"type": "string", "minLength": 1, "maxLength": 256}},
        "method": {"enum": ["HEAD", "GET"]},
        "maxHops": {"type": "integer", "minimum": 0, "maximum": 3},
        "canonical": {
          "type": "object", "additionalProperties": false, "required": ["origin"],
          "properties": {
            "origin": {"type": "string", "minLength": 1, "maxLength": 256},
            "path": {"type": "string", "minLength": 1, "maxLength": 256},
            "paths": {"type": "array", "minItems": 1, "maxItems": 8, "items": {"type": "string", "minLength": 1, "maxLength": 256}}
          }, "oneOf": [{"required": ["path"]}, {"required": ["paths"]}]
        },
        "embeddedDestination": {
          "type": "object", "additionalProperties": false, "required": ["origin", "pathPrefix"],
          "properties": {
            "origin": {"type": "string", "minLength": 1, "maxLength": 256},
            "pathPrefix": {"type": "string", "minLength": 2, "maxLength": 256}
          }
        },
        "acceptFinalLocationAtLimit": {"type": "boolean"},
        "source": {"$ref": "#/$defs/redirectEndpoint"},
        "target": {"$ref": "#/$defs/redirectEndpoint"},
        "maxRedirects": {"const": 1},
        "key": {
          "type": "object", "additionalProperties": false,
          "required": ["queryParam", "format", "cardinality"],
          "properties": {
            "queryParam": {"$ref": "#/$defs/redirectParamName"},
            "format": {"enum": ["digits", "alnum"]},
            "cardinality": {"const": "one"}
          }
        },
        "canonicalQuery": {"type": "array", "minItems": 1, "maxItems": 16, "items": {"$ref": "#/$defs/redirectParamName"}}
      },
      "oneOf": [
        {"required": ["allowedHosts", "forbiddenPathPatterns"],
          "properties": {"source": false, "maxRedirects": false, "target": false, "key": false, "canonicalQuery": false}},
        {"required": ["source", "maxRedirects", "target", "key", "canonicalQuery"],
          "properties": {"allowedHosts": false, "forbiddenPathPatterns": false, "maxHops": false, "embeddedDestination": false, "canonical": false, "acceptFinalLocationAtLimit": false}}
      ]
    },
    "redirectParamName": {"type": "string", "minLength": 1, "maxLength": 64},
    "redirectEndpoint": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "origin": {"type": "string", "minLength": 1, "maxLength": 256},
        "path": {"type": "string", "minLength": 1, "maxLength": 256}
      },
      "required": ["origin", "path"]
    },
    "ratioParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "numerator": {"$ref": "#/$defs/fieldName"},
        "decimals": {"type": "integer", "minimum": 0, "maximum": 8},
        "zero": {"const": "null"},
        "denominator": {"$ref": "#/$defs/fieldName"},
        "rounding": {"enum": ["round", "floor", "ceil"]}
      },
      "required": ["numerator", "denominator"]
    },
    "normalizeTextParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {"field": {"$ref": "#/$defs/fieldName"}},
      "required": ["field"]
    },
    "mapLabelParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "field": {"$ref": "#/$defs/fieldName"},
        "table": {
          "type": "array",
          "minItems": 1,
          "maxItems": 1000,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "properties": {
              "from": {"type": "string", "minLength": 1, "maxLength": 128},
              "to": {"type": "string", "minLength": 1, "maxLength": 128}
            },
            "required": ["from", "to"]
          }
        }
      },
      "required": ["field", "table"]
    },
    "dedupByFieldsParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "fields": {"type": "array", "minItems": 1, "maxItems": 64, "items": {"$ref": "#/$defs/fieldName"}},
        "keep": {"enum": ["earliest", "latest"]},
        "dateField": {"$ref": "#/$defs/fieldName"},
        "fallbackField": {"$ref": "#/$defs/fieldName"},
        "order": {"enum": ["input", "dateAsc", "dateDesc"]}
      },
      "required": ["fields", "keep", "dateField", "order"]
    },
    "plausibleRangeParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "field": {"$ref": "#/$defs/fieldName"},
        "min": {"type": "number", "minimum": -9007199254740991, "maximum": 9007199254740991},
        "max": {"type": "number", "minimum": -9007199254740991, "maximum": 9007199254740991},
        "inclusive": {"type": "boolean"}
      },
      "required": ["field", "min", "max", "inclusive"]
    },
    "inTimeWindowParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "dateField": {"$ref": "#/$defs/fieldName"},
        "fallbackField": {"$ref": "#/$defs/fieldName"},
        "window": {"enum": [...timeWindows]}
      },
      "required": ["dateField", "window"]
    },
    "minGroupSizeParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {"size": {"type": "integer", "minimum": 1, "maximum": 500}},
      "required": ["size"]
    },
    "medianParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {"field": {"$ref": "#/$defs/fieldName"}, "variant": {"enum": ["lower", "upper", "mean"]}},
      "required": ["field", "variant"]
    },
    "meanParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {"field": {"$ref": "#/$defs/fieldName"}, "rounding": {"enum": ["round", "floor", "ceil"]}},
      "required": ["field"]
    },
    "minParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {"field": {"$ref": "#/$defs/fieldName"}},
      "required": ["field"]
    },
    "maxParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {"field": {"$ref": "#/$defs/fieldName"}},
      "required": ["field"]
    },
    "countParams": {"type": "object", "additionalProperties": false, "properties": {}},
    "percentileClipParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "field": {"$ref": "#/$defs/fieldName"},
        "pLow": {"type": "number", "minimum": 0, "maximum": 1},
        "pHigh": {"type": "number", "minimum": 0, "maximum": 1}
      },
      "required": ["field", "pLow", "pHigh"]
    },
    "histogramParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "field": {"$ref": "#/$defs/fieldName"},
        "bucketSize": {"type": "number", "minimum": 1e-06, "maximum": 9007199254740991},
        "niceSteps": {
          "type": "array",
          "minItems": 1,
          "maxItems": 32,
          "items": {"type": "number", "minimum": 1e-06, "maximum": 9007199254740991}
        }
      },
      "required": ["field"],
      "oneOf": [{"required": ["bucketSize"]}, {"required": ["niceSteps"]}]
    },
    "groupByPeriodParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        ...periodProperties,
        "zone": {"type": "string", "minLength": 1, "maxLength": 64}
      },
      "required": ["dateField", "period", "zone"]
    },
    "groupByFieldParams": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "field": {"$ref": "#/$defs/fieldName"},
        "minGroupSize": {"type": "integer", "minimum": 1, "maximum": 500}
      },
      "required": ["field"]
    },
    "trendDirectionParams": {"type": "object", "additionalProperties": false, "properties": {}},
    "view": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "listing": listingSchema,
        "searchFields": {"type": "array", "minItems": 1, "maxItems": 16, "items": {"$ref": "#/$defs/fieldName"}},
        "fields": {"type": "array", "minItems": 1, "maxItems": 64, "items": {"$ref": "#/$defs/fieldName"}},
        "statistics": {
          "type": "array",
          "minItems": 1,
          "maxItems": 16,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "properties": {
              "name": {"$ref": "#/$defs/fieldName"},
              "population": {"enum": ["latestPerListing", "observations"]},
              "pipeline": {"type": "array", "minItems": 1, "maxItems": 16, "items": {"$ref": "#/$defs/viewStep"}}
            },
            "required": ["name", "pipeline"]
          }
        }
      },
      "minProperties": 1
    },
    "field": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "name": {"type": "string", "minLength": 1, "maxLength": 48},
        "type": {"enum": ["text", "number", "integer", "money", "date", "url", "enum", "month", "boolean", "urlList", "textList"]},
        "required": {"type": "boolean"},
        "display": {"type": "boolean"},
        "filterable": {"type": "boolean"},
        "locale": {"enum": ["de-CH", "de-DE", "en-US", "fr-CH"]},
        "currency": {"type": "string", "minLength": 1, "maxLength": 3},
        "values": {
          "type": "array",
          "minItems": 1,
          "maxItems": 64,
          "items": {"type": "string", "minLength": 1, "maxLength": 128}
        },
        "maxLength": {"type": "integer", "minimum": 1, "maximum": 4096},
        "fromInput": {"enum": ["subject", "receivedAt"]},
        "derive": {"$ref": "#/$defs/derivation"},
        "format": {"enum": ["slug", "literal"]}
      },
      "required": ["name", "type"]
    },
    "extract": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "validate": {"type": "array", "minItems": 1, "maxItems": 16, "items": {"$ref": "#/$defs/predicate"}},
        "select": {"type": "array", "minItems": 1, "maxItems": 16, "items": {"$ref": "#/$defs/selection"}},
        "expectedCount": expectedCountSchema,
        "html": htmlSchema,
        "json": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "items": {"type": "string", "minLength": 1, "maxLength": 256},
            "columns": {
              "type": "array",
              "minItems": 1,
              "maxItems": 64,
              "items": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                  "field": {"type": "string", "minLength": 1, "maxLength": 48},
                  "path": {"type": "string", "minLength": 1, "maxLength": 256}
                },
                "required": ["field", "path"]
              }
            }
          },
          "required": ["items", "columns"]
        },
        "lines": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "delimiter": {"type": "string", "minLength": 1, "maxLength": 16},
            "maxBytes": {"type": "integer", "minimum": 1, "maximum": 131072},
            "columns": {
              "type": "array",
              "minItems": 1,
              "maxItems": 64,
              "items": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                  "field": {"type": "string", "minLength": 1, "maxLength": 48},
                  "index": {"type": "integer", "minimum": 0, "maximum": 63},
                  "prefix": {"type": "string", "minLength": 1, "maxLength": 256}
                },
                "required": ["field", "index"]
              }
            }
          },
          "required": ["delimiter", "columns"]
        }
      },
      "oneOf": [{"required": ["html"]}, {"required": ["json"]}, {"required": ["lines"]}]
    },
    "network": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "allowedOrigins": {
          "type": "array",
          "minItems": 1,
          "maxItems": 16,
          "items": {"type": "string", "minLength": 1, "maxLength": 256}
        },
        "pathPrefixes": {
          "type": "array",
          "minItems": 1,
          "maxItems": 32,
          "items": {"type": "string", "minLength": 1, "maxLength": 256}
        },
        "maxBytes": {"type": "integer", "minimum": 1, "maximum": 9007199254740991},
        "timeoutMs": {"type": "integer", "minimum": 1, "maximum": 9007199254740991},
        "maxRequestsPerRun": {"type": "integer", "minimum": 1, "maximum": 9007199254740991},
        "maxRedirects": {"type": "integer", "minimum": 0, "maximum": 9007199254740991}
      },
      "required": ["allowedOrigins", "pathPrefixes"]
    },
    "projection": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "fields": {
          "type": "array",
          "minItems": 1,
          "maxItems": 64,
          "items": {"type": "string", "minLength": 1, "maxLength": 48}
        }
      },
      "required": ["fields"]
    },
    "newsletterMatch": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "senderDomain": {"type": "string", "minLength": 1, "maxLength": 256},
        "senderAddress": {"type": "string", "minLength": 1, "maxLength": 256},
        "subjectContains": {"type": "string", "minLength": 1, "maxLength": 256},
        "bodyContains": {"type": "string", "minLength": 1, "maxLength": 256}
      },
      "minProperties": 1
    },
    "crawlerMatch": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "origin": {"type": "string", "minLength": 1, "maxLength": 256},
        "pathPrefix": {"type": "string", "minLength": 1, "maxLength": 256},
        "pathGlob": {"type": "string", "minLength": 1, "maxLength": 256}
      },
      "minProperties": 2,
      "required": ["origin"],
      "maxProperties": 2
    }
  }
};

export default definitionSchema;
