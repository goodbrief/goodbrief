// Only server-authored column expressions and parameter placeholders enter these predicates.
export const comparisons = { eq: "=", lt: "<", lte: "<=", gt: ">", gte: ">=" } as const;
export type FilterOperator = keyof typeof comparisons | "contains";

export function literalText(value: unknown): value is string {
  return typeof value === "string" && value.length <= 256 && !!value.trim() &&
    !value.includes("\0") && !/[\uD800-\uDFFF]/u.test(value);
}

export function containsSql(column: string, parameter: string) {
  return `strpos(lower(${column}),lower(${parameter}))>0`;
}
