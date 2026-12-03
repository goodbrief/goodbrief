import { afterEach,describe,it,expect,vi } from "vitest";
import { app } from "../../app.js";
afterEach(()=>vi.unstubAllEnvs());
describe("lightweight application preserves origin and authentication boundaries",()=>{
  it("still hides the direct origin and requires authentication through the edge",async()=>{
    vi.stubEnv("EDGE_GATE","enforce");vi.stubEnv("EDGE_TOKEN","synthetic-edge");
    expect((await app.request('/health')).status).toBe(404);
    const headers={'X-Edge-Token':'synthetic-edge'};
    expect((await app.request('/health',{headers})).status).toBe(200);
    expect((await app.request('/api/articles',{headers})).status).toBe(401);
    expect((await app.request('/api/auth/security/session',{headers})).status).toBe(401);
  });
  it("keeps the browser preflight cache policy narrow without exposing user data",async()=>{
    vi.stubEnv("NODE_ENV", "production");
    const r=await app.request('/api/articles',{method:'OPTIONS',headers:{Origin:'https://app.goodbrief.co',
      'Access-Control-Request-Method':'GET','Access-Control-Request-Headers':'authorization'}});
    expect(r.status).toBe(204);expect(await r.text()).toBe('');
    expect(r.headers.get('Access-Control-Allow-Origin')).toBe('https://app.goodbrief.co');
    expect(r.headers.get('Access-Control-Max-Age')).toBe('600');
    const denied=await app.request('/api/articles',{method:'OPTIONS',headers:{Origin:'https://attacker.test','Access-Control-Request-Method':'GET'}});
    expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
  it.each(["production", "development", "test"])("limits localhost CORS grants in %s", async (env) => {
    vi.stubEnv("NODE_ENV", env);
    for (const origin of ["http://localhost:5173", "http://localhost:8080"]) {
      for (const method of ["GET", "OPTIONS"]) {
        const headers = new Headers({ Origin: origin });
        if (method === "OPTIONS") headers.set("Access-Control-Request-Method", "GET");
        const response = await app.request("/health", { method, headers });
        expect(response.headers.get("Access-Control-Allow-Origin")).toBe(env === "production" ? null : origin);
      }
    }
  });
});
