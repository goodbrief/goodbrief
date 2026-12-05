import type { Pool } from "pg";
import type { Context, Next } from "hono";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { createHash,randomUUID } from "node:crypto";
const state=vi.hoisted(()=>({getUser:vi.fn(async (): Promise<{ disabled?: boolean; emailVerified?: boolean }> => ({ disabled: false, emailVerified: true })),pool:null as Pool | null}));
vi.mock("../../lib/firebase.js", () => ({ getAuth: () => ({ getUser: state.getUser }) }));
vi.mock("../../lib/db.js",()=>({getPool:()=>state.pool,query:(s:string,a:unknown[])=>state.pool.query(s,a),queryOne:async(s:string,a:unknown[])=>(await state.pool.query(s,a)).rows[0]||null,queryRows:async(s:string,a:unknown[])=>(await state.pool.query(s,a)).rows}));
vi.mock("../../middleware/auth.js",()=>({requireAuth:async(c:Context,next:Next)=>{c.set("userId",c.req.header("X-Test-User")||"alice");await next();}}));
import { mcpRoutes,mcpUserRoutes } from "../mcp.js";
import { MCP_WRITE_PERMISSIONS,hashOpaque } from "../../lib/mcpAuth.js";
const dbUrl=process.env.MCP_TEST_DATABASE_URL;
const verifier="x".repeat(43),challenge=createHash("sha256").update(verifier).digest("base64url");
const callback="http://127.0.0.1/callback";
async function pending(){
  const id=randomUUID();await state.pool.query("INSERT INTO mcp_oauth_requests(id,client_id,redirect_uri,state,code_challenge,scope,resource,expires_at) VALUES($1,'test',$2,'state',$3,'articles:read','https://api-app.goodbrief.co/mcp',now()+interval '5 minutes')",[id,callback,challenge]);return id;
}
const consent=(id:string,body:unknown)=>mcpUserRoutes.request(`/authorize/${id}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
const token=(body:Record<string,string>)=>mcpRoutes.request("/oauth/token",{method:"POST",body:new URLSearchParams(body)});
async function redeem(response:Response,extra={}){
  const redirect=new URL((await response.json()).redirect_url);
  return token({grant_type:"authorization_code",code:redirect.searchParams.get("code")!,client_id:"test",redirect_uri:callback,code_verifier:verifier,...extra});
}
describe.skipIf(!dbUrl)("MCP initial permission consent (PostgreSQL)",()=>{
  useBaselineDatabase(dbUrl, db => { state.pool = db; });
  beforeAll(async()=>{
    await state.pool.query(`INSERT INTO profiles(user_id,approved) VALUES ('alice',true),('bob',false);
      INSERT INTO mcp_oauth_clients(client_id,client_name,redirect_uris) VALUES('test','Cursor','["http://127.0.0.1/callback"]')`);
  });
  it("exposes selected tools on the very first token, ignores client escalation and preserves rights through refresh",async()=>{
    const id=await pending();const info=await mcpUserRoutes.request(`/authorize/${id}`);
    expect((await info.json()).available_write_permissions).toEqual(MCP_WRITE_PERMISSIONS);
    const approved=await consent(id,{approved:true,permissions:["delivery","sources"],user_id:"bob"});
    const issued=await redeem(approved,{permissions:'["library","ai_actions"]'});expect(issued.status).toBe(200);
    const credentials=await issued.json();
    const list=await mcpRoutes.request("/mcp",{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${credentials.access_token}`},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list"})});
    const names=(await list.json()).result.tools.map((t)=>t.name);
    expect(names).toContain("upload_agent_news_attachment");expect(names).toContain("add_feed");expect(names).not.toContain("delete_article");expect(names).not.toContain("process_podcast_episode");
    const refreshed=await token({grant_type:"refresh_token",client_id:"test",refresh_token:credentials.refresh_token,permissions:'["ai_actions"]'});
    expect(refreshed.status).toBe(200);
    const row=(await state.pool.query("SELECT user_id,write_permissions FROM mcp_oauth_tokens WHERE access_token_hash=$1",[hashOpaque((await refreshed.json()).access_token)])).rows[0];
    expect(row).toEqual({user_id:"alice",write_permissions:["delivery","sources"]});
  });
  it("keeps omitted permissions read-only and rejects unknown rights without consuming approval",async()=>{
    const id=await pending();expect((await consent(id,{approved:true,permissions:["admin"]})).status).toBe(400);
    expect((await state.pool.query("SELECT consumed_at FROM mcp_oauth_requests WHERE id=$1",[id])).rows[0].consumed_at).toBeNull();
    const issued=await redeem(await consent(id,{approved:true}));const credentials=await issued.json();
    expect((await state.pool.query("SELECT write_permissions FROM mcp_oauth_tokens WHERE access_token_hash=$1",[hashOpaque(credentials.access_token)])).rows[0].write_permissions).toEqual([]);
  });
  it("requires explicit destructive permission on initial consent", async () => {
    const issued = await redeem(await consent(await pending(), { approved: true, permissions: ["sources", "destructive"] }));
    expect(issued.status).toBe(200);
    const credentials = await issued.json();
    const row = (await state.pool.query("SELECT write_permissions FROM mcp_oauth_tokens WHERE access_token_hash=$1", [hashOpaque(credentials.access_token)])).rows[0];
    expect(row.write_permissions).toEqual(["sources", "destructive"]);
  });
  it("denies without creating a code and prevents duplicate approval",async()=>{
    const denied=await consent(await pending(),{approved:false,permissions:["delivery"]});
    expect(new URL((await denied.json()).redirect_url).searchParams.get("error")).toBe("access_denied");
    const id=await pending();const responses=await Promise.all([consent(id,{approved:true,permissions:["sources"]}),consent(id,{approved:true,permissions:["library"]})]);
    expect(responses.map(r=>r.status).sort()).toEqual([200,404]);
  });
  it("does not permit unapproved accounts to grant permissions",async()=>{
    const response=await mcpUserRoutes.request(`/authorize/${await pending()}`,{method:"POST",headers:{"Content-Type":"application/json","X-Test-User":"bob"},body:JSON.stringify({approved:true,permissions:["delivery"]})});
    expect(response.status).toBe(403);
  });
  const rpc = (access: string, method = "tools/list", params?: unknown) => mcpRoutes.request("/mcp", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${access}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const change = (id: string, body: unknown, user = "alice") => mcpUserRoutes.request(`/connections/${id}/permissions`, { method: "POST", headers: { "Content-Type": "application/json", "X-Test-User": user }, body: JSON.stringify(body) });
  it("supports explicit initial settings-read consent even when the client omitted it", async () => {
    const id = await pending();
    expect((await (await mcpUserRoutes.request(`/authorize/${id}`)).json()).available_settings_read).toBe(true);
    expect((await consent(id, { approved: true, settings_read: "true" })).status).toBe(400);
    const issued = await redeem(await consent(id, { approved: true, settings_read: true, permissions: ["settings", "ai_actions"] }));
    const credentials = await issued.json();
    expect(credentials.scope).toBe("articles:read settings:read");
    const names = (await (await rpc(credentials.access_token)).json()).result.tools.map((tool) => tool.name);
    expect(names).toContain("get_user_settings");
    expect(names).toContain("update_user_settings");
  });
  it("does not infer settings-read from editing rights or client token/refresh parameters", async () => {
    const issued = await redeem(await consent(await pending(), { approved: true, permissions: ["settings", "ai_actions"] }), { scope: "articles:read settings:read", settings_read: "true" });
    const credentials = await issued.json();
    expect(credentials.scope).toBe("articles:read");
    const refreshed = await token({ grant_type: "refresh_token", client_id: "test", refresh_token: credentials.refresh_token, scope: "settings:read", settings_read: "true" });
    const next = await refreshed.json();
    expect(next.scope).toBe("articles:read");
    const names = (await (await rpc(next.access_token)).json()).result.tools.map((tool) => tool.name);
    expect(names).not.toContain("get_user_settings");
  });
  it("lets the owner grant/revoke settings-read immediately without losing editing rights or other scopes", async () => {
    const credentials = await (await redeem(await consent(await pending(), { approved: true, permissions: ["settings", "ai_actions"] }))).json();
    const row = (await state.pool.query("SELECT id FROM mcp_oauth_tokens WHERE access_token_hash=$1", [hashOpaque(credentials.access_token)])).rows[0];
    await state.pool.query("INSERT INTO profiles(user_id,approved) VALUES('charlie',true) ON CONFLICT DO NOTHING");
    const body = { settings_read: true };
    expect((await change(row.id, body, "charlie")).status).toBe(404);
    expect((await change(row.id, body, "bob")).status).toBe(403);
    expect((await change(row.id, { ...body, settings_read: "true" })).status).toBe(400);
    expect((await change(row.id, {})).status).toBe(400);
    expect((await change(row.id, { ...body, permissions: null })).status).toBe(400);
    const granted = await (await change(row.id, body)).json();
    expect(granted.scope).toBe("articles:read settings:read");
    expect(granted.write_permissions).toEqual(["settings", "ai_actions"]);
    expect((await (await change(row.id, body)).json()).scope).toBe(granted.scope);
    expect((await (await change(row.id, { permissions: ["settings", "ai_actions"] })).json()).scope).toBe(granted.scope);
    expect((await (await rpc(credentials.access_token)).json()).result.tools.some((tool) => tool.name === "get_user_settings")).toBe(true);
    const refreshed = await token({ grant_type: "refresh_token", client_id: "test", refresh_token: credentials.refresh_token });
    const next = await refreshed.json();
    expect(next.scope).toBe(granted.scope);
    expect((await (await change(row.id, { ...body, settings_read: false })).json()).scope).toBe("articles:read");
    const cachedCall = await (await rpc(next.access_token, "tools/call", { name: "get_user_settings", arguments: {} })).json();
    expect(cachedCall.result.isError).toBe(true);
    expect(JSON.stringify(cachedCall)).toContain("Missing OAuth scope: settings:read");
    expect((await (await rpc(next.access_token)).json()).result.tools.some((tool) => tool.name === "get_user_settings")).toBe(false);
  });
  it("honors an explicit off selection even if settings-read was requested", async () => {
    const id = await pending();
    await state.pool.query("UPDATE mcp_oauth_requests SET scope='articles:read settings:read' WHERE id=$1", [id]);
    const credentials = await (await redeem(await consent(id, { approved: true, settings_read: false }))).json();
    expect(credentials.scope).toBe("articles:read");
  });
  const approve = async () => consent(await pending(), { approved: true });
  const refresh = (value: string) => token({ grant_type: "refresh_token", client_id: "test", refresh_token: value });
  const settings = async (enabled: boolean) => mcpUserRoutes.request("/settings", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }),
  });

  it.each(["exchange", "disable"])("serializes exchange and disable when %s obtains the owner lock first", async first => {
    const code = await approve();
    const outstanding = await approve();
    const blocker = await state.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT approved FROM profiles WHERE user_id = 'alice' FOR NO KEY UPDATE");
    const waitForOwners = (count: number) => vi.waitFor(async () => {
      const locks = await state.pool.query(`SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`);
      expect(locks.rows[0].waiting).toBe(count);
    }, { timeout: 4000, interval: 10 });
    let exchange: Promise<Response>;
    let disable: Promise<Response>;
    try {
      if (first === "exchange") exchange = redeem(code);
      else disable = settings(false);
      await waitForOwners(1);
      if (first === "exchange") disable = settings(false);
      else exchange = redeem(code);
      await waitForOwners(2);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    expect((await disable).status).toBe(200);
    const issued = await exchange;
    expect(issued.status).toBe(first === "exchange" ? 200 : 400);
    expect((await settings(true)).status).toBe(200);
    if (issued.ok) {
      const credentials = await issued.json();
      expect((await rpc(credentials.access_token)).status).toBe(401);
      expect((await refresh(credentials.refresh_token)).status).toBe(400);
    }
    expect((await redeem(outstanding)).status).toBe(400);
    expect((await redeem(await approve())).status).toBe(200);
  });

  it.each(["approval", "enablement"])("rechecks %s before issuing tokens", async stateChange => {
    const code = await approve();
    try {
      if (stateChange === "approval") await state.pool.query("UPDATE profiles SET approved=false WHERE user_id='alice'");
      else await state.pool.query("UPDATE mcp_user_settings SET enabled=false WHERE user_id='alice'");
      expect((await redeem(code)).status).toBe(400);
    } finally {
      await state.pool.query("UPDATE profiles SET approved=true WHERE user_id='alice'");
      await settings(true);
    }
  });

  it.each([
    ["code", "disabled"], ["refresh", "disabled"], ["access", "disabled"],
    ["code", "unverified"], ["refresh", "unverified"], ["access", "unverified"],
  ])("retires grants on %s when the owner is %s", async (path, condition) => {
    const credentials = await (await redeem(await approve())).json();
    const code = await approve();
    const unused = await approve();
    if (path !== "access") expect((await rpc(credentials.access_token)).status).toBe(200);
    state.getUser.mockResolvedValueOnce({ disabled: condition === "disabled", emailVerified: condition !== "unverified" });
    const response = path === "code" ? await redeem(code)
      : path === "refresh" ? await refresh(credentials.refresh_token) : await rpc(credentials.access_token);
    expect(response.status).toBe(path === "access" ? 401 : 400);
    expect((await rpc(credentials.access_token)).status).toBe(401);
    expect((await refresh(credentials.refresh_token)).status).toBe(400);
    expect((await redeem(unused)).status).toBe(400);
  });

  it.each([{ disabled: false }, { emailVerified: true }])("retries an incomplete owner record %j", async record => {
    const code = await approve();
    state.getUser.mockResolvedValueOnce(record);
    expect((await redeem(code.clone())).status).toBe(503);
    expect((await redeem(code)).status).toBe(200);
  });

  it("returns a temporary failure until grant retirement can finish", async () => {
    const credentials = await (await redeem(await approve())).json();
    const code = await approve();
    await state.pool.query("ALTER TABLE mcp_oauth_tokens ADD CONSTRAINT fixture_retirement_pending CHECK (revoked_at IS NULL) NOT VALID");
    try {
      for (const request of [() => rpc(credentials.access_token), () => refresh(credentials.refresh_token), () => redeem(code.clone())]) {
        state.getUser.mockResolvedValueOnce({ disabled: true, emailVerified: true });
        const response = await request();
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ error: "temporarily_unavailable" });
        expect(response.headers.has("WWW-Authenticate")).toBe(false);
      }
    } finally {
      await state.pool.query("ALTER TABLE mcp_oauth_tokens DROP CONSTRAINT fixture_retirement_pending");
    }
    state.getUser.mockResolvedValueOnce({ disabled: true, emailVerified: true });
    expect((await rpc(credentials.access_token)).status).toBe(401);
    expect((await redeem(code)).status).toBe(400);
    expect((await refresh(credentials.refresh_token)).status).toBe(400);
  });

  it("retires grants for a removed identity", async () => {
    const credentials = await (await redeem(await approve())).json();
    state.getUser.mockRejectedValueOnce({ code: "auth/user-not-found" });
    expect((await refresh(credentials.refresh_token)).status).toBe(400);
    expect((await rpc(credentials.access_token)).status).toBe(401);
  });

  it("retries account lookup failures without consuming credentials", async () => {
    const code = await approve();
    state.getUser.mockRejectedValueOnce(new Error("lookup unavailable"));
    expect((await redeem(code.clone())).status).toBe(503);
    const credentials = await (await redeem(code)).json();
    state.getUser.mockRejectedValueOnce(new Error("lookup unavailable"));
    expect((await refresh(credentials.refresh_token)).status).toBe(503);
    state.getUser.mockRejectedValueOnce(new Error("lookup unavailable"));
    expect((await rpc(credentials.access_token)).status).toBe(503);
    state.getUser.mockClear();
    expect((await rpc(credentials.access_token)).status).toBe(200);
    expect((await rpc(credentials.access_token)).status).toBe(200);
    expect(state.getUser).toHaveBeenCalledTimes(1);
    expect((await refresh(credentials.refresh_token)).status).toBe(200);
    expect(state.getUser).toHaveBeenCalledTimes(2);
  });
});
