import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../../app.js";
import { apiIngress, clientAddress, loadBalancerApiUrl, requiredIngressSecrets } from "../../lib/apiIngress.js";
import { loadBalancerGate } from "../edgeGate.js";

const verifyToken = vi.hoisted(() => vi.fn());
vi.mock("google-auth-library", async original => ({
  ...await original<typeof import("google-auth-library")>(),
  OAuth2Client: class { verifyIdToken = verifyToken; },
}));
const publicHost = "api.example.com";
const nativeHost = ["fixture-api", "run.app"].join(".");
const workerHeaders = { "CF-Connecting-IP": "192.0.2.1", "X-Forwarded-For": "unverified, 192.0.2.2" };
afterEach(() => vi.unstubAllEnvs());

it("keeps Worker gate, startup secrets, preflight and address decisions with today's settings", async () => {
  vi.stubEnv("EDGE_GATE", "enforce");
  vi.stubEnv("EDGE_TOKEN", "synthetic-edge");
  const probe = new Hono().get("/", c => c.json([clientAddress(c, "rate-limit"), clientAddress(c, "audit")]));
  for (const setting of [undefined, "", "edge-worker"]) {
    vi.stubEnv("API_INGRESS", setting);
    expect(apiIngress()).toBe("edge-worker");
    expect(requiredIngressSecrets()).toEqual(["CRON_SECRET", "EDGE_TOKEN"]);
    expect((await app.request("/health")).status).toBe(404);
    expect((await app.request("/health", { headers: { "X-Edge-Token": "synthetic-edge" } })).status).toBe(200);
    expect((await app.request("/health", { method: "OPTIONS" })).status).toBe(204);
    expect(await (await probe.request("/", { headers: workerHeaders })).json()).toEqual(["192.0.2.1", "unverified, 192.0.2.2"]);
    expect(await (await probe.request("/", { headers: { "X-Real-IP": "192.0.2.3" } })).json()).toEqual([null, "192.0.2.3"]);
  }
});

describe("load balancer ingress", () => {
  beforeEach(() => {
    vi.stubEnv("API_INGRESS", "load-balancer");
    vi.stubEnv("API_BASE_URL", "https://" + publicHost);
    vi.stubEnv("CLOUD_RUN_API_URL", "https://" + nativeHost);
    vi.stubEnv("CRON_SECRET", "synthetic-cron");
    vi.stubEnv("EDGE_GATE", "monitor");
  });
  function request(host: string, path: string, method = "GET", headers = {}) {
    return app.request("http://" + host + path, { method, headers: { Host: host, ...headers },
      body: method === "POST" ? "{}" : undefined });
  }

  it("requires the exact public authority for public routes and preflight", async () => {
    expect(requiredIngressSecrets()).toEqual(["CRON_SECRET"]);
    expect((await request(publicHost, "/health")).status).toBe(200);
    expect((await request(publicHost + ":443", "/health")).status).toBe(200);
    expect((await request(publicHost, "/api/articles")).status).toBe(401);
    expect((await request(publicHost, "/api/articles", "OPTIONS")).status).toBe(204);
    const forged = { "X-Forwarded-Host": publicHost, Forwarded: "host=" + publicHost,
      "X-Edge-Token": "synthetic-edge", Authorization: "Bearer synthetic-cron" };
    for (const host of [nativeHost, publicHost + ".example.com", publicHost + ":8443"]) {
      for (const method of ["GET", "OPTIONS"]) expect((await request(host, "/health", method, forged)).status).toBe(404);
    }
    expect((await request(publicHost, "/health", "GET", { Host: nativeHost })).status).toBe(404);
    expect((await request(nativeHost, "/health", "GET", { Host: publicHost })).status).toBe(404);
    expect((await request(nativeHost, "/api/podcast/00000000-0000-4000-8000-000000000001")).status).toBe(404);
    const mcp = await request(publicHost, "/mcp", "POST", { "Accept-Encoding": "gzip" });
    expect(mcp.status).toBe(401);
    expect(mcp.headers.get("Content-Encoding")).toBeNull();
  });

  it("keeps native task and Scheduler deliveries bound to their existing credentials", async () => {
    vi.stubEnv("GCP_PROJECT", "example-project");
    const audience = "https://" + nativeHost;
    const claims = { aud: audience, iss: "accounts.google.com", email_verified: true,
      sub: "fixture", email: `goodbrief-api@${process.env.GCP_PROJECT}.iam.gserviceaccount.com`, exp: Math.floor(Date.now() / 1000) + 60 };
    verifyToken.mockResolvedValue({ getPayload: () => claims });
    const cron = { Authorization: "Bearer synthetic-cron" };
    const oidc = { Authorization: "Bearer fixture.payload.signature" };
    expect((await request(nativeHost, "/api/stories/worker", "POST")).status).toBe(404);
    expect((await request(nativeHost, "/api/stories/worker", "POST", cron)).status).toBe(400); // Handler checked run_id
    expect((await request("other-" + nativeHost, "/api/stories/worker", "POST", cron)).status).toBe(404);
    expect((await request(nativeHost, "/api/admin/delete-user", "POST", cron)).status).toBe(401);
    expect((await request(nativeHost, "/api/admin/delete-user", "POST", oidc)).status).toBe(400); // Handler checked body
    expect(verifyToken).toHaveBeenCalledWith({ audience, idToken: "fixture.payload.signature" });
    verifyToken.mockResolvedValue({ getPayload: () => ({ ...claims, aud: "other" }) });
    expect((await request(nativeHost, "/api/admin/delete-user", "POST", oidc)).status).toBe(404);
  });

  it("uses only the load balancer address suffix for limits and audit", async () => {
    const probe = new Hono().use("*", loadBalancerGate).get("/", c => c.json([
      clientAddress(c, "rate-limit"), clientAddress(c, "audit"),
    ]));
    for (const [chain, expected] of [
      ["forged, 2001:db8::1, 192.0.2.5", "2001:db8::1"],
      ["192.0.2.4, 192.0.2.5", "192.0.2.4"], ["192.0.2.4", null],
      ["forged, 192.0.2.5", null], ["192.0.2.4, forged", null], ["", null],
    ]) {
      const response = await probe.request("http://" + publicHost, { headers: {
        Host: publicHost, ...workerHeaders, "X-Real-IP": "192.0.2.9", "X-Forwarded-For": chain,
      } });
      expect(await response.json()).toEqual([expected, expected]);
    }
  });

  it("keeps public CSP reports from one peer in one rate-limit bucket", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2030, 0, 1));
    try {
      for (let i = 1; i <= 11; i++) {
        const response = await request(publicHost, "/api/security-reports/csp", "POST", {
          "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2." + i,
          "X-Forwarded-For": "192.0.2." + i + ", 192.0.2.42, 192.0.2.5",
        });
        expect(response.status).toBe(i === 11 ? 429 : 204);
      }
      const other = await request(publicHost, "/api/security-reports/csp", "POST", {
        "Content-Type": "application/json", "X-Forwarded-For": "192.0.2.43, 192.0.2.5",
      });
      expect(other.status).toBe(204);
    } finally { clock.mockRestore(); }
  });

  it("passes an open response stream through ingress before its last chunk", async () => {
    let finish: () => void;
    const body = new ReadableStream<string>({ start(controller) {
      controller.enqueue("first");
      finish = () => { controller.enqueue("last"); controller.close(); };
    } });
    const probe = new Hono().use("*", loadBalancerGate)
      .post("/mcp", () => new Response(body.pipeThrough(new TextEncoderStream())));
    const response = await probe.request("http://" + publicHost + "/mcp", { method: "POST", headers: { Host: publicHost } });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    expect(await reader.read()).toEqual({ value: "first", done: false });
    finish();
    expect(await reader.read()).toEqual({ value: "last", done: false });
    expect((await reader.read()).done).toBe(true);
  });

  it("fails closed on an unknown mode or an invalid public load balancer origin", () => {
    vi.stubEnv("API_INGRESS", "monitor");
    expect(apiIngress).toThrow("Invalid deployment setting API_INGRESS");
    vi.stubEnv("API_INGRESS", "load-balancer");
    for (const url of ["", "https://" + nativeHost, "http://" + publicHost, "https://" + publicHost + "/api"]) {
      vi.stubEnv("API_BASE_URL", url);
      expect(loadBalancerApiUrl).toThrow("Invalid deployment setting API_BASE_URL");
    }
  });
});
