import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const connect = vi.hoisted(() => vi.fn());
vi.mock("../../lib/firebase.js", () => ({ getAuth: () => ({ getUser: async () => ({ disabled: false, emailVerified: true }) }) }));
vi.mock("../../lib/db.js", () => ({
  getPool: () => ({ connect }),
  query: vi.fn(),
  queryOne: vi.fn(),
  queryRows: vi.fn(),
}));
vi.mock("../../middleware/auth.js", () => ({ requireAuth: vi.fn() }));

import { mcpRoutes, mcpUserRoutes } from "../mcp.js";
import { requireAuth } from "../../middleware/auth.js";
import {query,queryOne} from "../../lib/db.js";
import * as mcpTools from "../../lib/mcpTools.js";
import { MCP_CONTENT_SAFETY, MCP_CONTENT_TRUST } from "../../lib/mcpUntrustedContent.js";

describe("MCP protocol routes", () => {
  const customIssuer = "https://api.example.com";
  const customApp = "https://app.example.com";
  beforeEach(() => {
    vi.stubEnv("API_BASE_URL", customIssuer + "/");
    vi.stubEnv("APP_ORIGIN", customApp + "/");
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    { issuer: customIssuer, app: customApp, configuredApp: customApp + "/" },
    { issuer: "https://api-app.goodbrief.co", app: "https://app.goodbrief.co", configuredApp: undefined },
  ])("publishes discovery and the bearer challenge for $issuer", async ({ issuer, app, configuredApp }) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("API_BASE_URL", issuer);
    vi.stubEnv("APP_ORIGIN", configuredApp);
    for (const suffix of ["", "/mcp"]) {
      const discovery = await mcpRoutes.request(`/.well-known/oauth-authorization-server${suffix}`);
      expect(discovery.status).toBe(200);
      await expect(discovery.json()).resolves.toMatchObject({
        issuer,
        authorization_response_iss_parameter_supported: true,
        authorization_endpoint: issuer + "/oauth/authorize",
        token_endpoint: issuer + "/oauth/token",
        registration_endpoint: issuer + "/oauth/register",
        revocation_endpoint: issuer + "/oauth/revoke",
        service_documentation: app,
      });
      const resource = await mcpRoutes.request(`/.well-known/oauth-protected-resource${suffix}`);
      expect(resource.status).toBe(200);
      await expect(resource.json()).resolves.toMatchObject({
        resource: issuer + "/mcp", authorization_servers: [issuer], resource_documentation: app,
      });
    }
    const challenge = await mcpRoutes.request("/mcp", { method: "POST" });
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get("www-authenticate")).toContain(`resource_metadata="${issuer}/.well-known/oauth-protected-resource"`);
  });

  it("returns the issuer on an invalid-scope redirect to the registered callback", async () => {
    const callback = "http://localhost/callback?existing=1&iss=stale";
    vi.mocked(queryOne).mockResolvedValueOnce({ redirect_uris: [callback] });
    const request = new URLSearchParams({
      client_id: "test", redirect_uri: callback, response_type: "code", state: "test/state",
      code_challenge: "x".repeat(43), code_challenge_method: "S256", scope: "unknown",
    });
    const response = await mcpRoutes.request(`/oauth/authorize?${request}`);
    expect(response.status).toBe(302);
    const redirect = new URL(response.headers.get("location")!);
    expect(redirect.searchParams.getAll("iss")).toEqual([customIssuer]);
    expect(redirect.searchParams.get("error")).toBe("invalid_scope");
    expect(redirect.searchParams.get("state")).toBe("test/state");
    expect(redirect.searchParams.get("existing")).toBe("1");
  });

  it.each([true, false])("returns the issuer on the consent callback (approved=%s)", async (approved) => {
    vi.mocked(requireAuth).mockImplementationOnce(async (c, next) => {
      c.set("userId", "test-user");
      await next();
    });
    vi.mocked(queryOne).mockResolvedValueOnce({ approved: true });
    const request = {
      id: "request", client_id: "test", redirect_uri: "http://localhost/callback",
      state: "test/state", expires_at: Date.now() + 60_000,
    };
    connect.mockResolvedValueOnce({
      query: async (sql: string) => ({ rows: sql.startsWith("SELECT approved") ? [{ approved: true }] : [request] }),
      release: vi.fn(),
    });
    const response = await mcpUserRoutes.request("/authorize/request", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approved }),
    });
    expect(response.status).toBe(200);
    const { redirect_url } = await response.json() as { redirect_url: string };
    const params = new URL(redirect_url).searchParams;
    expect(params.getAll("iss")).toEqual([customIssuer]);
    expect(params.get("state")).toBe(request.state);
    if (approved) expect(params.get("code")).toBeTruthy();
    else expect(params.get("error")).toBe("access_denied");
  });

  it("opens consent on the configured frontend for the configured resource", async () => {
    const callback = "http://localhost/callback";
    vi.mocked(queryOne).mockResolvedValueOnce({ redirect_uris: [callback] });
    const request = new URLSearchParams({
      client_id: "test", redirect_uri: callback, response_type: "code", state: "test",
      code_challenge: "x".repeat(43), code_challenge_method: "S256", resource: customIssuer + "/mcp",
    });
    const response = await mcpRoutes.request(`/oauth/authorize?${request}`);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(/^https:\/\/app\.example\.com\/\?mcp_authorize=gb_mcp_req_/);
  });

  it("rejects dynamic registrations with an untrusted callback host", async () => {
    const response = await mcpRoutes.request("https://api-app.goodbrief.co/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "Fake", redirect_uris: ["https://attacker.example/callback"] }),
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "invalid_redirect_uri" });
  });

  it("allows only the loopback port to change between registration and authorization", async () => {
    const redirectUris = [
      "https://vscode.dev/redirect",
      "http://127.0.0.1/",
      "http://localhost:49152/oauth/callback",
      "http://[::1]/callback?client=1",
    ];
    const registration = await mcpRoutes.request("/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: redirectUris }),
    });
    expect(registration.status).toBe(201);
    const client = await registration.json();
    expect(client.redirect_uris).toEqual(redirectUris);

    for (const [uri, status] of [
      ["https://vscode.dev/redirect", 302],
      ["http://127.0.0.1:33419/", 302],
      ["http://localhost:50001/oauth/callback", 302],
      ["http://[::1]:65535/callback?client=1", 302],
      ["https://vscode.dev:443/redirect", 400],
      ["https://insiders.vscode.dev/redirect", 400],
      ["http://localhost:50001/", 400],
      ["http://localhost:50001/./oauth/callback", 400],
      ["http://[::1]:65535/callback?client=2", 400],
      ["http://127.0.0.1:65536/", 400],
    ] as const) {
      vi.mocked(queryOne).mockResolvedValueOnce(client);
      const params = new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: uri,
        response_type: "code",
        state: "test",
        code_challenge_method: "S256",
        code_challenge: "x".repeat(43),
      });
      const response = await mcpRoutes.request(`/oauth/authorize?${params}`);
      expect(response.status, uri).toBe(status);
      if (status === 302) {
        expect(query).toHaveBeenLastCalledWith(expect.stringContaining("INSERT INTO mcp_oauth_requests"),
          expect.arrayContaining([uri]));
      }
    }
  });

  it("rejects oversized public OAuth and MCP request bodies", async () => {
    const response = await mcpRoutes.request("https://api-app.goodbrief.co/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "x".repeat(300_000), redirect_uris: ["http://localhost:3000/callback"] }),
    });
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({ error: "request_too_large" });
  });

  it("serves current uncached tool schemas and the bumped version to delivery clients",async()=>{
    vi.mocked(queryOne).mockResolvedValue({id:"token-test",user_id:"alice",client_id:"client",client_name:"test",scope:"",write_permissions:["delivery"]});
    vi.mocked(query, { partial: true }).mockResolvedValue({rows:[]});
    const send=(method:string)=>mcpRoutes.request("https://api-app.goodbrief.co/mcp",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer synthetic-test-only"},body:JSON.stringify({jsonrpc:"2.0",id:1,method})});
    const list=await send("tools/list");
    expect(list.headers.get("cache-control")).toBe("no-store");
    const body=await list.json();
    expect(body.result.tools.map((t)=>t.name)).toContain("upload_agent_news_attachment");
    expect(body.result.tools.map((t)=>t.name)).not.toContain("import_agent_news_attachment");
    expect(JSON.stringify(body.result.tools)).not.toContain("openai/fileParams");
    expect(body.result.tools.find((t)=>t.name==="deliver_content").inputSchema.properties).not.toHaveProperty("references");
    const init=await send("initialize");
    const initBody=await init.json();
    expect(initBody.result.serverInfo.version).toBe("1.5.0");
    expect(initBody.result.instructions).toContain("newsletter");
    expect(initBody.result.instructions).toContain("attachment");
    expect(initBody.result.instructions).toContain("adapter record");
    expect(initBody.result.instructions).toContain("external URLs");
    vi.mocked(queryOne).mockReset();
    vi.mocked(query).mockReset();
  });

  it("marks untrusted content results at the tools/call serializer without bloating control tools", async () => {
    vi.mocked(queryOne).mockResolvedValue({
      id: "token-test", user_id: "alice", client_id: "client", client_name: "test",
      scope: "articles:read recaps:read settings:read", write_permissions: ["library"],
    });
    vi.mocked(query, { partial: true }).mockResolvedValue({ rows: [] });
    const execute = vi.spyOn(mcpTools, "executeMcpTool");
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const response = await mcpRoutes.request("https://api-app.goodbrief.co/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer synthetic-test-only" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      expect(response.status).toBe(200);
      return (await response.json()).result;
    };
    try {
      for (const name of ["fetch", "search", "preview_recap_edition", "source_list", "refresh_article_content"]) {
        execute.mockResolvedValueOnce({ id: "item-1", content: "synthetic", content_trust: "spoofed" });
        const result = await call(name);
        expect(result.structuredContent).toEqual({
          content_trust: MCP_CONTENT_TRUST,
          content_safety: MCP_CONTENT_SAFETY,
          id: "item-1",
          content: "synthetic",
        });
        expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
      }

      for (const name of ["connection_get_provider_status", "get_recap_status", "create_tag", "list_recap_editions"]) {
        execute.mockResolvedValueOnce({ ok: true });
        const result = await call(name);
        expect(result.structuredContent).toEqual({ ok: true });
        expect(result.structuredContent).not.toHaveProperty("content_trust");
        expect(result.structuredContent).not.toHaveProperty("content_safety");
        expect(JSON.parse(result.content[0].text)).toEqual({ ok: true });
      }
    } finally {
      execute.mockRestore();
      vi.mocked(queryOne).mockReset();
      vi.mocked(query).mockReset();
    }
  });

  it("rejects malformed RPC envelopes and argument arrays without crashing",async()=>{
    vi.mocked(queryOne).mockResolvedValue({id:"token-test",user_id:"alice",client_id:"client",scope:"articles:read",write_permissions:[]});
    vi.mocked(query, { partial: true }).mockResolvedValue({rows:[]});
    try {
      for(const body of [null,[],{jsonrpc:"2.0",method:123},{jsonrpc:"2.0",method:"tools/call",params:[]},
        {jsonrpc:"2.0",method:"tools/call",params:{name:"search",arguments:[]}},
        {jsonrpc:"2.0",method:"tools/call",params:{name:{private:"value"}}}]) {
        const response=await mcpRoutes.request("https://api-app.goodbrief.co/mcp",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer synthetic-test-only"},body:JSON.stringify(body)});
        expect(response.status).toBe(400);expect(JSON.stringify(await response.json())).not.toContain("private");
      }
    }finally{vi.mocked(queryOne).mockReset();vi.mocked(query).mockReset();}
  });

  it("does not log unexpected provider messages containing private signed URLs",async()=>{
    vi.mocked(queryOne).mockResolvedValue({id:"token-test",user_id:"alice",client_id:"client",scope:"articles:read",write_permissions:[]});
    vi.mocked(query, { partial: true }).mockResolvedValue({rows:[]});
    const execute=vi.spyOn(mcpTools,"executeMcpTool").mockRejectedValueOnce(new Error("https://private.example/file?signature=never-log-this"));
    const log=vi.spyOn(console,"error").mockImplementation(()=>{});
    try {
      const response=await mcpRoutes.request("https://api-app.goodbrief.co/mcp",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer synthetic-test-only"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"search",arguments:{query:"x"}}})});
      expect(JSON.stringify(await response.json())).not.toContain("signature");
      expect(log).toHaveBeenCalledWith("MCP tool error",{userId:"alice",tool:"search",errorType:"Error"});
      expect(JSON.stringify(log.mock.calls)).not.toContain("never-log-this");
    }finally{execute.mockRestore();log.mockRestore();vi.mocked(queryOne).mockReset();vi.mocked(query).mockReset();}
  });

  it("returns clear ai_actions permission errors for AI-affecting recap writes over JSON-RPC", async () => {
    vi.mocked(queryOne).mockResolvedValue({
      id: "token-test", user_id: "alice", client_id: "client", client_name: "test",
      scope: "settings:read", write_permissions: ["settings"],
    });
    vi.mocked(query, { partial: true }).mockResolvedValue({ rows: [] });
    const post = (body: Record<string, unknown>) => mcpRoutes.request("https://api-app.goodbrief.co/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer synthetic-test-only" },
      body: JSON.stringify(body),
    });
    try {
      const listRes = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(listRes.status).toBe(200);
      const listedNames = ((await listRes.json()).result.tools as Array<{ name: string }>).map(t => t.name);
      for (const hidden of [
        "set_recap_module_prompt", "recap_set_module_prompt",
        "rollback_recap_revision", "recap_rollback_revision",
      ]) {
        expect(listedNames).not.toContain(hidden);
      }
      for (const listed of [
        "create_recap_edition", "recap_create_edition",
        "update_recap_edition", "recap_update_edition",
        "create_recap_module", "update_recap_module",
        "reorder_recap_modules",
      ]) {
        expect(listedNames).toContain(listed);
      }

      const id = "00000000-0000-4000-8000-000000000010";
      for (const [name, args] of [
        ["create_recap_edition", { key: "weekly", label: "Weekly", schedule: { hour: 8, days: [1] } }],
        ["update_recap_edition", { edition_id: "morning", expected_version: 1, model: "gemini-2.5-pro" }],
        ["update_recap_edition", { edition_id: "morning", expected_version: 1, period_mode: "since_last_run" }],
        ["set_recap_module_prompt", { module_id: id, prompt_snippet: "Focus on policy." }],
        ["rollback_recap_revision", { revision_id: id }],
        ["create_recap_module", { edition_id: "morning", key: "notes", title: "Notes", kind: "prose", renderer: "list", prompt_snippet: null }],
        ["update_recap_module", { module_id: id, expected_version: 1, custom_ref: { declarative: { prompt_snippet: "Focus on policy." } } }],
      ] as const) {
        const res = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } });
        expect(res.status).toBe(200);
        const result = (await res.json()).result;
        expect(result.isError, name).toBe(true);
        expect(result.content[0].text, name).toBe("Missing write permission: ai_actions");
      }
    } finally {
      vi.mocked(queryOne).mockReset();
      vi.mocked(query).mockReset();
    }
  });

  it("rate-limits dynamic-registration bursts before they can amplify database work", async () => {
    let response: Response | null = null;
    for (let index = 0; index < 21; index++) {
      response = await mcpRoutes.request("https://api-app.goodbrief.co/oauth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.50" },
        body: JSON.stringify({ client_name: `Client ${index}`, redirect_uris: ["http://localhost:3000/callback"] }),
      });
    }
    expect(response?.status).toBe(429);
    await expect(response?.json()).resolves.toMatchObject({ error: "slow_down" });
    expect(response?.headers.get("retry-after")).toBe("60");
  });
});
