import { AuthoringError } from "./mcp.js";

export const authoringService = {
  async propose(owner: string, input: unknown) {
    const { propose } = await import("./proposals.js");
    return propose(owner, input);
  },
  async testProposal(owner: string, input: unknown) {
    const { testProposal } = await import("./proposals.js");
    return testProposal(owner, input);
  },
  async getResult(owner: string, input: unknown) {
    const { getResult } = await import("./proposals.js");
    return getResult(owner, input);
  },
};
export type AuthoringService = typeof authoringService;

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
