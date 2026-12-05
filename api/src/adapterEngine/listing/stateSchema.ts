import { object, string, integer, boolean, choice, record } from "../../lib/mcpControlSchema.js";

const scalar = { type: "number", minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER };
export const listingStateSchema = object({
  page: integer(1, 2147483647), pageSize: integer(1, 200), dedup: boolean, q: string(256),
  filters: record({ anyOf: [string(256), object({ min: scalar, max: scalar })] }),
  sort: object({ field: string(48), direction: choice("asc", "desc") }, ["field", "direction"]),
});
