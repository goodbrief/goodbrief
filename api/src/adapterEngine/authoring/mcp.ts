import type { ToolDefinition } from "../../lib/mcpTools.js";
import type { authoringService } from "./proposals.js";
import { AuthoringError } from "./input.js";

export type AuthoringService = typeof authoringService;
const id = { type: "string", format: "uuid" };
const input = (properties: Record<string, unknown>, required: string[]) =>
  ({ type: "object", additionalProperties: false, properties, required });
const byId = input({ proposalId: id }, ["proposalId"]);
const group = { type: "array", minItems: 1, maxItems: 8, items: { type: "object",
  description: "Newsletter envelope and recorded body, or crawler URL and recorded response body." } };
function tool(name: string, title: string, description: string, inputSchema: Record<string, unknown>, readOnlyHint = false): ToolDefinition {
  return { name, title, description, inputSchema,
    annotations: { readOnlyHint, destructiveHint: false, idempotentHint: readOnlyHint, openWorldHint: false } };
}
export const authoringTools = [
  tool("propose_adapter", "Propose an adapter", "Save a version 1 candidate and positive and negative samples for offline review.",
    input({ definitionId: id, baseRevision: { type: "integer", minimum: 0 }, candidate: { type: "object" },
      samples: input({ positive: group, negative: group, now: { type: "integer" } }, ["positive", "negative"]) },
      ["baseRevision", "candidate", "samples"])),
  tool("test_adapter_proposal", "Test an adapter proposal", "Replay the proposal on its recorded samples.", byId),
  tool("get_adapter_proposal_result", "Get an adapter proposal result", "Read the candidate, fixture digest and preview results.", byId, true),
];
export function executeAuthoringTool(service: AuthoringService, owner: string, scopes: Set<string>, permissions: Set<string>,
  name: string, args: unknown) {
  if (!scopes.has("articles:read")) throw new AuthoringError(403, "Missing OAuth scope: articles:read");
  if (!permissions.has("sources")) throw new AuthoringError(403, "Missing write permission: sources");
  switch (name) {
    case "propose_adapter": return service.propose(owner, args);
    case "test_adapter_proposal": return service.testProposal(owner, args);
    case "get_adapter_proposal_result": return service.getResult(owner, args);
    default: throw new AuthoringError(400, "Unknown authoring tool");
  }
}
