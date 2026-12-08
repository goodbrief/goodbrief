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
import { query, queryOne, queryRows } from "../../lib/db.js";
import { hashOpaque } from "../../lib/mcpAuth.js";
import {
  MCP_RATE_LIMIT_ERROR_CODE,
  MCP_RATE_LIMIT_TOTAL_PER_MINUTE,
  MCP_RATE_LIMIT_WINDOW_SECONDS,
  MCP_RATE_LIMIT_WRITE_PER_MINUTE,
} from "../../lib/mcpRateLimit.js";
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
    connect.mockImplementation(async () => ({
      query: async (sql: string) => {
        if (sql.includes("FROM mcp_usage")) return { rows: [{ total_calls: 0, write_calls: 0, total_retry_after: null, write_retry_after: null }] };
        if (sql.includes("INSERT INTO mcp_usage")) return { rows: [{ id: "usage-fixture" }] };
        return { rows: [] };
      },
      release: vi.fn(),
    }));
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
      connect.mockReset();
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
    connect.mockResolvedValueOnce({
      query: async (sql: string) => {
        if (sql.includes("FROM mcp_usage")) return { rows: [{ total_calls: 0, write_calls: 0, total_retry_after: null, write_retry_after: null }] };
        if (sql.includes("INSERT INTO mcp_usage")) return { rows: [{ id: "usage-err-fixture" }] };
        return { rows: [] };
      },
      release: vi.fn(),
    });
    const execute=vi.spyOn(mcpTools,"executeMcpTool").mockRejectedValueOnce(new Error("https://private.example/file?signature=never-log-this"));
    const log=vi.spyOn(console,"error").mockImplementation(()=>{});
    try {
      const response=await mcpRoutes.request("https://api-app.goodbrief.co/mcp",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer synthetic-test-only"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"search",arguments:{query:"x"}}})});
      expect(JSON.stringify(await response.json())).not.toContain("signature");
      expect(log).toHaveBeenCalledWith("MCP tool error",{userId:"alice",tool:"search",errorType:"Error"});
      expect(JSON.stringify(log.mock.calls)).not.toContain("never-log-this");
    }finally{execute.mockRestore();log.mockRestore();connect.mockReset();vi.mocked(queryOne).mockReset();vi.mocked(query).mockReset();}
  });

  it("returns clear ai_actions permission errors for AI-affecting recap writes over JSON-RPC", async () => {
    vi.mocked(queryOne).mockResolvedValue({
      id: "token-test", user_id: "alice", client_id: "client", client_name: "test",
      scope: "settings:read", write_permissions: ["settings"],
    });
    vi.mocked(query, { partial: true }).mockResolvedValue({ rows: [] });
    connect.mockImplementation(async () => ({
      query: async (sql: string) => {
        if (sql.includes("FROM mcp_usage")) return { rows: [{ total_calls: 0, write_calls: 0, total_retry_after: null, write_retry_after: null }] };
        if (sql.includes("INSERT INTO mcp_usage")) return { rows: [{ id: "usage-fixture" }] };
        return { rows: [] };
      },
      release: vi.fn(),
    }));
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
      connect.mockReset();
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

  it("reserves before execution, updates reserved rows on ok/error, enforces per-user limits across in-flight calls, and resets after the window", async () => {
    type UsageRow = {
      id: string;
      userId: string;
      tokenId: string | null;
      toolName: string;
      status: string;
      resultCount: number;
      durationMs: number;
      writePermission: string | null;
      targetId: string | null;
      createdAt: number;
    };
    const usage: UsageRow[] = [];
    let nextId = 1;
    let nowMs = 1_700_000_000_000;
    let failNextUpdate = false;

    const aliceTokenHash = hashOpaque("synthetic-rate-alice");
    const bobTokenHash = hashOpaque("synthetic-rate-bob");
    vi.mocked(queryOne).mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes("FROM mcp_oauth_tokens")) {
        const userId = params?.[0] === bobTokenHash ? "bob" : params?.[0] === aliceTokenHash ? "alice" : null;
        if (!userId) return null;
        return {
          id: `token-${userId}`, user_id: userId, client_id: "client", client_name: "test",
          scope: "articles:read recaps:read stories:read settings:read",
          write_permissions: ["library", "sources", "ai_actions"],
        };
      }
      return null;
    });

    // Simulate PostgreSQL per-user advisory-locked reservation transactions.
    const lockTails = new Map<string, Promise<void>>();
    connect.mockImplementation(async () => {
      let pendingInsert: UsageRow | null = null;
      let releaseLock: (() => void) | null = null;
      return {
        query: async (sql: string, params?: unknown[]) => {
          if (sql === "BEGIN") return { rows: [], rowCount: 0 };
          if (sql.includes("pg_advisory_xact_lock")) {
            const key = String(params?.[0] || "");
            const previous = lockTails.get(key) ?? Promise.resolve();
            let done!: () => void;
            const current = new Promise<void>(resolve => { done = resolve; });
            lockTails.set(key, previous.then(() => current));
            await previous;
            releaseLock = done;
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes("FROM mcp_usage")) {
            const userId = String(params?.[0] || "");
            const windowMs = Number(params?.[1] || MCP_RATE_LIMIT_WINDOW_SECONDS) * 1000;
            const recent = usage.filter(row => row.userId === userId && row.createdAt > nowMs - windowMs);
            const recentWrites = recent.filter(row => row.writePermission !== null);
            const oldestTotal = recent.reduce<number | null>((min, row) => min === null ? row.createdAt : Math.min(min, row.createdAt), null);
            const oldestWrite = recentWrites.reduce<number | null>((min, row) => min === null ? row.createdAt : Math.min(min, row.createdAt), null);
            return {
              rows: [{
                total_calls: recent.length,
                write_calls: recentWrites.length,
                total_retry_after: oldestTotal === null ? null : Math.ceil((oldestTotal + windowMs - nowMs) / 1000),
                write_retry_after: oldestWrite === null ? null : Math.ceil((oldestWrite + windowMs - nowMs) / 1000),
              }],
              rowCount: 1,
            };
          }
          if (sql.includes("INSERT INTO mcp_usage")) {
            pendingInsert = {
              id: `usage-${nextId++}`,
              userId: String(params?.[0] || ""),
              tokenId: (params?.[1] as string | null) ?? null,
              toolName: String(params?.[2] || ""),
              status: String(params?.[3] || ""),
              resultCount: 0,
              durationMs: 0,
              writePermission: (params?.[4] as string | null) ?? null,
              targetId: null,
              createdAt: nowMs,
            };
            return { rows: [{ id: pendingInsert.id }], rowCount: 1 };
          }
          if (sql === "COMMIT") {
            if (pendingInsert) {
              usage.push(pendingInsert);
              pendingInsert = null;
            }
            releaseLock?.();
            releaseLock = null;
            return { rows: [], rowCount: 0 };
          }
          if (sql === "ROLLBACK") {
            pendingInsert = null;
            releaseLock?.();
            releaseLock = null;
            return { rows: [], rowCount: 0 };
          }
          return { rows: [], rowCount: 0 };
        },
        release: vi.fn(),
      };
    });

    vi.mocked(query).mockImplementation((async (sql: string, params?: unknown[]) => {
      if (sql.includes("UPDATE mcp_usage")) {
        if (failNextUpdate) {
          failNextUpdate = false;
          throw new Error("transient update error");
        }
        const row = usage.find(entry => entry.id === params?.[4] && entry.userId === params?.[5]);
        if (row) {
          row.status = String(params?.[0] || "");
          row.resultCount = Number(params?.[1] ?? 0);
          row.durationMs = Number(params?.[2] ?? 0);
          row.targetId = (params?.[3] as string | null) ?? null;
        }
      }
      return { rows: [], rowCount: 1 };
    }) as typeof query);

    const execute = vi.spyOn(mcpTools, "executeMcpTool");
    const sendCall = (name: string, args: Record<string, unknown> = {}, id = 1, token = "synthetic-rate-alice") => mcpRoutes.request("https://api-app.goodbrief.co/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
    });

    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // 1. Reservation happens BEFORE tool execution, and completion UPDATES that exact row to ok.
      let releaseSlowTool!: () => void;
      const slowGate = new Promise<void>(resolve => { releaseSlowTool = resolve; });
      let sawPendingDuringRun = false;
      execute.mockImplementationOnce(async () => {
        sawPendingDuringRun = usage.length === 1
          && usage[0].status === "pending"
          && usage[0].userId === "alice"
          && usage[0].tokenId === "token-alice"
          && usage[0].toolName === "save_article"
          && usage[0].writePermission === "library";
        await slowGate;
        return { article: { id: "art-1" } };
      });
      const slowPromise = sendCall("save_article", { url: "https://example.com/a" }, 1);
      // Wait for reservation to commit and executeMcpTool to start.
      await vi.waitFor(() => expect(sawPendingDuringRun).toBe(true));

      // 2. Error path updates the reserved row in place to status='error' with target_id and still counts it.
      execute.mockRejectedValueOnce(new Error("Article not found"));
      const errRes = await sendCall("fact_check_article", { article_id: "art-missing" }, 2);
      expect(errRes.status).toBe(200);
      await expect(errRes.json()).resolves.toMatchObject({
        result: { isError: true, content: [{ text: "Article not found" }] },
      });
      expect(usage).toHaveLength(2);
      expect(usage[1]).toMatchObject({
        userId: "alice",
        tokenId: "token-alice",
        toolName: "fact_check_article",
        status: "error",
        resultCount: 0,
        writePermission: "library",
        targetId: "art-missing",
      });

      // 3. Final UPDATE failure does not fail the tool response and keeps the reserved call counted.
      failNextUpdate = true;
      execute.mockResolvedValueOnce({ results: [{ id: "r1" }, { id: "r2" }] });
      const updateErrRes = await sendCall("summarize_article", { article_id: "art-2" }, 3);
      expect(updateErrRes.status).toBe(200);
      expect(usage).toHaveLength(3);
      expect(usage[2]).toMatchObject({ toolName: "summarize_article", status: "pending", writePermission: "library" });

      // Release the first slow call and verify its reserved row is updated to ok (still 3 rows total).
      releaseSlowTool();
      const slowRes = await slowPromise;
      expect(slowRes.status).toBe(200);
      expect(usage).toHaveLength(3);
      expect(usage[0]).toMatchObject({
        userId: "alice",
        tokenId: "token-alice",
        toolName: "save_article",
        status: "ok",
        resultCount: 1,
        writePermission: "library",
        targetId: "art-1",
      });

      // 4. Fill remaining write slots (counting the in-flight/completed/error/pending-failed-update rows).
      execute.mockResolvedValue({ ok: true });
      const writeTools = [
        "generate_recap",
        "fact_check_article",
        "summarize_article",
        "save_article",
        "preview_publication_source",
      ];
      for (let i = 3; i < MCP_RATE_LIMIT_WRITE_PER_MINUTE; i++) {
        const res = await sendCall(writeTools[i % writeTools.length], {}, i + 1);
        expect(res.status).toBe(200);
      }
      expect(execute).toHaveBeenCalledTimes(MCP_RATE_LIMIT_WRITE_PER_MINUTE);
      expect(usage).toHaveLength(MCP_RATE_LIMIT_WRITE_PER_MINUTE);

      // Next write/AI call is rejected without executing the tool or recording a usage row.
      nowMs += 10_000;
      const writeBlocked = await sendCall("generate_recap", {}, 99);
      expect(writeBlocked.status).toBe(429);
      expect(writeBlocked.headers.get("retry-after")).toBe("50");
      await expect(writeBlocked.json()).resolves.toMatchObject({
        jsonrpc: "2.0",
        id: 99,
        error: {
          code: MCP_RATE_LIMIT_ERROR_CODE,
          message: expect.stringContaining("rate limit exceeded"),
          data: { error_code: "RATE_LIMIT_EXCEEDED", tier: "write", limit: MCP_RATE_LIMIT_WRITE_PER_MINUTE, retryable: true },
        },
      });
      expect(execute).toHaveBeenCalledTimes(MCP_RATE_LIMIT_WRITE_PER_MINUTE);
      expect(usage).toHaveLength(MCP_RATE_LIMIT_WRITE_PER_MINUTE);

      // Read tools continue to work until the general limit is reached.
      const remainingReads = MCP_RATE_LIMIT_TOTAL_PER_MINUTE - MCP_RATE_LIMIT_WRITE_PER_MINUTE;
      for (let i = 0; i < remainingReads; i++) {
        const res = await sendCall("list_articles", {}, 200 + i);
        expect(res.status).toBe(200);
      }
      expect(execute).toHaveBeenCalledTimes(MCP_RATE_LIMIT_TOTAL_PER_MINUTE);
      expect(usage).toHaveLength(MCP_RATE_LIMIT_TOTAL_PER_MINUTE);

      // Over the general limit, reads are also rejected without executing or logging usage.
      const readBlocked = await sendCall("list_articles", {}, 400);
      expect(readBlocked.status).toBe(429);
      expect(readBlocked.headers.get("retry-after")).toBe("50");
      await expect(readBlocked.json()).resolves.toMatchObject({
        jsonrpc: "2.0",
        id: 400,
        error: {
          code: MCP_RATE_LIMIT_ERROR_CODE,
          message: expect.stringContaining("rate limit exceeded"),
          data: { error_code: "RATE_LIMIT_EXCEEDED", tier: "total", limit: MCP_RATE_LIMIT_TOTAL_PER_MINUTE, retryable: true },
        },
      });
      expect(execute).toHaveBeenCalledTimes(MCP_RATE_LIMIT_TOTAL_PER_MINUTE);
      expect(usage).toHaveLength(MCP_RATE_LIMIT_TOTAL_PER_MINUTE);

      // Limits are per user: another account is unaffected while alice is rate-limited.
      const bobAllowed = await sendCall("generate_recap", {}, 450, "synthetic-rate-bob");
      expect(bobAllowed.status).toBe(200);
      expect(execute).toHaveBeenCalledTimes(MCP_RATE_LIMIT_TOTAL_PER_MINUTE + 1);

      // Repeated rejected attempts do not extend the window; once the window expires, calls succeed again.
      nowMs += MCP_RATE_LIMIT_WINDOW_SECONDS * 1000;
      const writeAfterReset = await sendCall("save_article", {}, 500);
      expect(writeAfterReset.status).toBe(200);
      const readAfterReset = await sendCall("search", {}, 501);
      expect(readAfterReset.status).toBe(200);
      expect(execute).toHaveBeenCalledTimes(MCP_RATE_LIMIT_TOTAL_PER_MINUTE + 3);
    } finally {
      execute.mockRestore();
      log.mockRestore();
      connect.mockReset();
      vi.mocked(queryOne).mockReset();
      vi.mocked(query).mockReset();
    }
  });

  it("excludes pending mcp_usage rows from the 30-day usage summary on GET /status", async () => {
    vi.mocked(requireAuth).mockImplementationOnce(async (c, next) => {
      c.set("userId", "alice");
      await next();
    });
    vi.mocked(queryOne)
      .mockResolvedValueOnce({ approved: true })
      .mockResolvedValueOnce({ enabled: true })
      .mockResolvedValueOnce({ calls_30d: 4, last_call_at: "2026-12-08T00:00:00Z" });
    vi.mocked(queryRows).mockResolvedValueOnce([]);
    try {
      const response = await mcpUserRoutes.request("/status");
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        enabled: true,
        usage: { calls_30d: 4, last_call_at: "2026-12-08T00:00:00Z" },
      });
      const usageCall = vi.mocked(queryOne).mock.calls.find(([sql]) => sql.includes("FROM mcp_usage"));
      expect(usageCall?.[0]).toContain("status <> 'pending'");
      expect(usageCall?.[1]).toEqual(["alice"]);
    } finally {
      vi.mocked(queryOne).mockReset();
      vi.mocked(queryRows).mockReset();
    }
  });
});
