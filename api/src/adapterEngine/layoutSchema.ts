const selector = { type: "string", minLength: 1, maxLength: 256 };
const name = { type: "string", minLength: 1, maxLength: 48 };
const attribute = { type: "string", minLength: 1, maxLength: 64 };
const bound = { type: "integer", minimum: 1, maximum: 8 };
const closed = { type: "object", additionalProperties: false };

export const htmlColumns = {
  type: "array", minItems: 1, maxItems: 64,
  items: { ...closed, properties: {
    field: name, selector, attribute, preserveBreaks: { type: "boolean" }, scope: { enum: ["item", "document", "anchor"] },
    all: { ...closed, properties: { selector, attribute, limit: bound }, required: ["selector", "limit"] },
  }, required: ["field"] },
};

export const htmlSchema = {
  ...closed, properties: {
    items: selector, columns: htmlColumns,
    layouts: { type: "array", minItems: 1, maxItems: 8, items: {
      ...closed, properties: {
        name, items: selector, start: selector, ancestorLevels: bound,
        includeFollowingUntil: selector, maxFollowing: bound,
        requiredAnchor: { ...closed, properties: {
          tag: { const: "a" }, attribute: { ...closed,
            properties: { title: selector, name: attribute, value: selector },
            oneOf: [{ required: ["title"] }, { required: ["name", "value"] }],
          },
          textEquals: selector,
        }, required: ["tag"] },
        columns: htmlColumns,
      }, required: ["name", "columns"],
    } },
  }, oneOf: [{ required: ["layouts"] }, { required: ["items", "columns"] }],
};

export const expectedCountSchema = {
  ...closed, properties: {
    source: { const: "subject" }, grammar: { const: "leadingInteger" }, whenPresent: { const: true },
    zeroIsFailure: { enum: ["whenExpected", "whenLinksPresent"] },
    compare: { const: "recognizedCards" }, onMismatch: { const: "warn" },
  }, required: ["source", "grammar", "whenPresent", "compare", "onMismatch"],
};
