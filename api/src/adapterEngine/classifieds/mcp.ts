import type { ToolDefinition } from "../../lib/mcpTools.js";
import { AuthoringError } from "../authoring/mcp.js";
import { activateInput, createInput, listInput } from "./schemas.js";

export const classifiedsTools: ToolDefinition[] = [
  { name: "list_classifieds_sources", title: "List classifieds sources",
    description: "List your classifieds sources, including empty sources. listing_count is the default Listings grid total. Pass next_cursor as cursor for the next page.",
    inputSchema: listInput, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: "create_classifieds_source", title: "Create a classifieds source",
    description: "Create an email or HTTPS crawl source. Email sources return an inbound address. Each owner can have up to 25.",
    inputSchema: createInput, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } },
  { name: "activate_classifieds_source", title: "Approve a classifieds binding",
    description: "Confirm a passing, current listing proposal for your classifieds feed. Review the candidate and test result before approval.",
    inputSchema: activateInput, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
];
export const classifiedsTool = (name: string) => classifiedsTools.find(tool => tool.name === name);

export async function executeClassifieds(tool: ToolDefinition, owner: string, scopes: Set<string>, permissions: Set<string>, input: unknown) {
  if (!scopes.has("articles:read")) throw new AuthoringError(403, "Missing OAuth scope: articles:read");
  if (!tool.annotations.readOnlyHint && !permissions.has("sources")) throw new AuthoringError(403, "Missing write permission: sources");
  const { list, create, activate } = await import("./service.js");
  switch (tool.name) {
    case "list_classifieds_sources": return list(owner, input);
    case "create_classifieds_source": return create(owner, input);
    case "activate_classifieds_source": return activate(owner, input);
    default: throw new AuthoringError(400, "Unknown classifieds tool");
  }
}
