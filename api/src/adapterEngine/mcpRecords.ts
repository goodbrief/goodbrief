import type { ToolDefinition } from "../lib/mcpTools.js";
import { recordInputs, type AdapterRecordService } from "./recordService.js";

export const recordReadScope = "articles:read";
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const adapterRecordTools: ToolDefinition[] = [
  { name: "list_adapter_records", title: "List adapter records", description: "List your adapter records newest first, optionally within one feed.", inputSchema: recordInputs.list, annotations },
  { name: "search_adapter_records", title: "Search adapter records", description: "Search declared record fields over full history with date bounds, exact totals and binding-scoped typed filters.", inputSchema: recordInputs.search, annotations },
  { name: "fetch_adapter_record", title: "Fetch adapter record", description: "Fetch one of your adapter records by ID.", inputSchema: recordInputs.fetch, annotations },
];

export function executeAdapterRecordTool(service: AdapterRecordService, ownerId: string, scopes: Set<string>, name: string, args: Record<string, unknown>) {
  if (!scopes.has(recordReadScope)) throw new Error(`Missing OAuth scope: ${recordReadScope}`);
  switch (name) {
    case "list_adapter_records": return service.listRecords(ownerId, args);
    case "search_adapter_records": return service.searchRecords(ownerId, args);
    case "fetch_adapter_record": return service.getRecord(ownerId, args);
    default: throw new Error("Unknown adapter record tool");
  }
}
