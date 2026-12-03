// Compatibility exports: MCP and UI lists use the same bounded read policy.
export { queryRows, queryOne, ReadBudgetError as McpReadBudgetError } from "./boundedReadDb.js";
