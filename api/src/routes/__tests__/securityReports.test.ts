import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ log: vi.fn() }));
vi.mock("../../lib/errorLogger.js", () => ({ logError: state.log }));
import { createSecurityReportsRoutes, sanitizeCspReport } from "../securityReports.js";
import { requestBodyLimit } from "../../middleware/requestLimits.js";
const body = { "document-uri": "https://app.goodbrief.co/?article=private-id&token=private-token", "effective-directive": "script-src-elem", "blocked-uri": "https://secret-host.example/private?secret=abc", "source-file": "https://app.goodbrief.co/assets/private.js?key=abc", "script-sample": "secret source", "original-policy": "secret policy", referrer: "https://private.example/" };
beforeEach(() => state.log.mockReset().mockResolvedValue(undefined));
afterEach(() => vi.unstubAllEnvs());
const post = (app: ReturnType<typeof createSecurityReportsRoutes>, value: unknown, headers = {}) => app.request("/csp", { method: "POST", headers: { "Content-Type": "application/csp-report", ...headers }, body: JSON.stringify(value) });
describe("privacy-bounded browser CSP telemetry", () => {
  it("retains only fixed-vocabulary categories and no identifying input", () => {
    expect(sanitizeCspReport({ "csp-report": body })).toEqual({ directive: "script-src-elem", disposition: "enforce", blocked: "external", source: "app", trust: "unverified-browser-report" });
  });
  it("accepts native legacy/Reporting API formats and deduplicates", async () => {
    const app = createSecurityReportsRoutes();
    expect((await post(app, { "csp-report": body })).status).toBe(204);
    expect((await post(app, [{ type: "csp-violation", body: { documentURL: body["document-uri"], effectiveDirective: "script-src-elem", blockedURL: body["blocked-uri"], sourceFile: body["source-file"] } }], { "Content-Type": "application/reports+json" })).status).toBe(204);
    expect(state.log).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(state.log.mock.calls);
    for (const secret of ["private", "token", "secret-host", "secret policy", "secret source"]) expect(logged).not.toContain(secret);
  });
  it("ignores foreign documents, unknown directives and unrelated report types", async () => {
    const app = createSecurityReportsRoutes();
    await post(app, [{ "csp-report": { ...body, "document-uri": "https://evil.test" } }, { "csp-report": { ...body, "effective-directive": "secret" } }, { type: "crash", body }]);
    expect(state.log).not.toHaveBeenCalled();
    expect((await post(app, { "csp-report": body }, { Origin: "https://evil.test" })).status).toBe(403);
  });
  it("caps bytes, batch size and per-caller request rate", async () => {
    expect(requestBodyLimit("/api/security-reports/csp")).toBe(16 * 1024);
    expect((await post(createSecurityReportsRoutes(), "x".repeat(17_000))).status).toBe(413);
    expect((await post(createSecurityReportsRoutes(), Array(21).fill({ "csp-report": body }))).status).toBe(400);
    const app = createSecurityReportsRoutes();
    for (let i = 0; i < 10; i++) expect((await post(app, {})).status).toBe(204);
    expect((await post(app, {})).status).toBe(429);
  });
  it("rejects unsupported MIME and malformed JSON without logging raw input", async () => {
    const app = createSecurityReportsRoutes();
    expect((await post(app, {}, { "Content-Type": "text/plain" })).status).toBe(415);
    expect((await app.request("/csp", { method: "POST", headers: { "Content-Type": "application/json" }, body: "sensitive malformed" })).status).toBe(400);
    expect(state.log).not.toHaveBeenCalled();
  });
});

it("accepts reports only from configured readers and classifies the configured API", async () => {
  const reader = "https://reader.example.com";
  const alias = "https://alias.example.net";
  const api = "https://api.example.net";
  vi.stubEnv("APP_ORIGIN", reader);
  vi.stubEnv("ADDITIONAL_READER_ORIGINS", alias);
  vi.stubEnv("API_BASE_URL", api);
  const app = createSecurityReportsRoutes();
  const report = { "csp-report": { ...body, "document-uri": alias + "/page", "blocked-uri": api + "/api/private", "source-file": reader } };
  expect((await post(app, report, { Origin: alias })).status).toBe(204);
  expect(state.log).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ source: "app", blocked: "api" }) }));
  expect(sanitizeCspReport({ "csp-report": body })).toBeNull();
  expect((await post(app, report, { Origin: new URL(body["document-uri"]).origin })).status).toBe(403);
});
