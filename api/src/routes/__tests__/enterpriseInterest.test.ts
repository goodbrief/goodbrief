import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app as fullApp } from "../../app.js";
import { requestBodyLimit } from "../../middleware/requestLimits.js";
import { createEnterpriseInterestRoutes } from "../enterpriseInterest.js";

const MARKETING = "https://goodbrief.co";

function validPayload(overrides: Record<string, unknown> = {}) {
  return {
    name: "Ada Lovelace",
    email: "ada@example.com",
    company: "Analytical Engine Co",
    message: "We want GoodBrief wired into our internal feeds and Slack alerts.",
    website: "",
    openedAt: Date.now() - 10_000,
    ...overrides,
  };
}

function post(
  routes: ReturnType<typeof createEnterpriseInterestRoutes>,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return routes.request("/enterprise-interest", {
    method: "POST",
    headers: {
      Origin: MARKETING,
      "Content-Type": "text/plain;charset=UTF-8",
      "CF-Connecting-IP": "203.0.113.10",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /api/public/enterprise-interest", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue(new Response(JSON.stringify({ id: "email-1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("RESEND_API_KEY", "re_synthetic_test_key");
    vi.stubEnv("ENTERPRISE_INTEREST_EMAIL", "enterprise@example.com");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("sends exactly one Resend email with escaped HTML, reply_to, idempotency key and exact CORS headers", async () => {
    const routes = createEnterpriseInterestRoutes();
    const payload = validPayload({
      name: 'Ada <script>"&\'\u0007',
      company: "Acme & Sons <Inc>\r\nBcc: evil@example.com " + "x".repeat(100),
      message: "Line 1 <img onerror=alert(1)>\r\nLine 2\u0000 & 'quoted'",
      unknownExtraKey: "ignored",
    });

    const response = await post(routes, payload);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(MARKETING);
    expect(response.headers.get("Vary")).toContain("Origin");
    expect(response.headers.get("Cache-Control")).toBe("no-store");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init?.method).toBe("POST");
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer re_synthetic_test_key");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["Idempotency-Key"]).toMatch(/^enterprise-interest:[0-9a-f]{64}$/);

    const sent = JSON.parse(String(init?.body));
    // A hosted layer substitutes the sender placeholder, so check the shape rather than the literal.
    expect(sent.from).toMatch(/^GoodBrief <[^<>\s]+@[^<>\s]+>$/);
    expect(sent.to).toEqual(["enterprise@example.com"]);
    expect(sent.reply_to).toBe("ada@example.com");
    expect(sent.subject).toMatch(/^Enterprise interest: Acme & Sons <Inc>Bcc: evil@example\.com x+$/);
    expect(sent.subject.length).toBeLessThanOrEqual("Enterprise interest: ".length + 80);
    expect(sent.subject).not.toMatch(/[\r\n]/);
    expect(sent.text).toContain('Name: Ada <script>"&\'');
    expect(sent.text).not.toContain("\u0000");
    expect(sent.text).not.toContain("\u0007");
    expect(sent.text).not.toContain("ignored");
    expect(sent.html).toContain("&lt;script&gt;&quot;&amp;&#39;");
    expect(sent.html).toContain("&lt;img onerror=alert(1)&gt;");
    expect(sent.html).not.toContain("<script>");
    expect(sent.html).not.toContain("<img");
  });

  it("mounts on the main app without widening global CORS for other routes", async () => {
    vi.stubEnv("EDGE_GATE", "monitor");

    const response = await fullApp.request("/api/public/enterprise-interest", {
      method: "POST",
      headers: {
        Origin: MARKETING,
        "Content-Type": "text/plain;charset=UTF-8",
        "CF-Connecting-IP": "203.0.113.99",
      },
      body: JSON.stringify(validPayload()),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(MARKETING);
    expect(response.headers.get("Vary")).toContain("Origin");

    const health = await fullApp.request("/health", {
      method: "GET",
      headers: { Origin: MARKETING },
    });
    expect(health.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("rejects unsupported MIME types, invalid JSON, strict type mismatches and bad emails", async () => {
    expect((await post(createEnterpriseInterestRoutes(), validPayload(), { "Content-Type": "multipart/form-data" })).status).toBe(415);
    expect((await post(createEnterpriseInterestRoutes(), "not-json")).status).toBe(400);
    expect((await post(createEnterpriseInterestRoutes(), [])).status).toBe(400);

    const badPayloads = [
      validPayload({ name: 123 }),
      validPayload({ name: "   \u0000\u0007 " }),
      validPayload({ company: null }),
      validPayload({ message: ["array"] }),
      validPayload({ email: "ada@example.com\r\nBcc: x@example.com" }),
      validPayload({ email: "ada@example.com, bob@example.com" }),
      validPayload({ email: "Ada <ada@example.com>" }),
      validPayload({ email: "ada @example.com" }),
      validPayload({ email: "no-at-sign" }),
      validPayload({ email: "ada@nodot" }),
      validPayload({ email: "ada@.example.com" }),
      validPayload({ email: "ada@example..com" }),
    ];

    for (const bad of badPayloads) {
      const response = await post(createEnterpriseInterestRoutes(), bad);
      expect(response.status).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("enforces field length caps and the 8 KiB request body limit", async () => {
    expect(requestBodyLimit("/api/public/enterprise-interest")).toBe(8 * 1024);

    expect((await post(createEnterpriseInterestRoutes(), validPayload({ name: "a".repeat(101) }))).status).toBe(400);
    expect((await post(createEnterpriseInterestRoutes(), validPayload({ company: "c".repeat(151) }))).status).toBe(400);
    expect((await post(createEnterpriseInterestRoutes(), validPayload({ email: "a".repeat(245) + "@example.com" }))).status).toBe(400);
    expect((await post(createEnterpriseInterestRoutes(), validPayload({ message: "m".repeat(2001) }))).status).toBe(400);
    expect((await post(createEnterpriseInterestRoutes(), "x".repeat(8 * 1024 + 1))).status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns silent 200 without mailing when the honeypot is populated", async () => {
    const routes = createEnterpriseInterestRoutes();
    const response = await post(routes, validPayload({ website: "https://spam.example" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns silent 200 without mailing when minimum fill time check fails", async () => {
    const now = Date.now();
    const badTimestamps: unknown[] = [
      undefined,
      "12345",
      Number.NaN,
      now + 5_000,
      now - 1_500,
      now - 24 * 60 * 60 * 1000 - 1_000,
    ];
    for (const openedAt of badTimestamps) {
      const response = await post(createEnterpriseInterestRoutes(), validPayload({ openedAt }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects foreign origins with 403 and emits CORS headers only for exact allowed origins", async () => {
    for (const badOrigin of ["https://evil.test", "https://goodbrief.co.evil.test", "http://goodbrief.co"]) {
      const response = await post(createEnterpriseInterestRoutes(), validPayload(), { Origin: badOrigin });
      expect(response.status).toBe(403);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    }

    const www = await post(createEnterpriseInterestRoutes(), validPayload(), { Origin: "https://www.goodbrief.co" });
    expect(www.status).toBe(200);
    expect(www.headers.get("Access-Control-Allow-Origin")).toBe("https://www.goodbrief.co");

    const noOrigin = await createEnterpriseInterestRoutes().request("/enterprise-interest", {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8", "CF-Connecting-IP": "203.0.113.11" },
      body: JSON.stringify(validPayload()),
    });
    expect(noOrigin.status).toBe(200);
    expect(noOrigin.headers.get("Access-Control-Allow-Origin")).toBeNull();

    vi.stubEnv("MARKETING_ORIGIN", "https://marketing.example.com");
    const overridden = await post(createEnterpriseInterestRoutes(), validPayload(), { Origin: "https://marketing.example.com" });
    expect(overridden.status).toBe(200);
    expect(overridden.headers.get("Access-Control-Allow-Origin")).toBe("https://marketing.example.com");

    const oldDefault = await post(createEnterpriseInterestRoutes(), validPayload(), { Origin: MARKETING });
    expect(oldDefault.status).toBe(403);
    expect(oldDefault.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const reader = await post(createEnterpriseInterestRoutes(), validPayload(), { Origin: "https://app.goodbrief.co" });
    expect(reader.status).toBe(200);
    expect(reader.headers.get("Access-Control-Allow-Origin")).toBe("https://app.goodbrief.co");
  });

  it("enforces per-caller (3/10m) and global (20/h) rate limits with Retry-After", async () => {
    const routes = createEnterpriseInterestRoutes();
    for (let i = 0; i < 3; i++) {
      expect((await post(routes, validPayload(), { "CF-Connecting-IP": "203.0.113.20" })).status).toBe(200);
    }
    const perCallerBlocked = await post(routes, validPayload(), { "CF-Connecting-IP": "203.0.113.20" });
    expect(perCallerBlocked.status).toBe(429);
    expect(Number(perCallerBlocked.headers.get("Retry-After"))).toBeGreaterThan(0);

    const globalRoutes = createEnterpriseInterestRoutes();
    for (let i = 0; i < 20; i++) {
      const ip = `203.0.113.${100 + i}`;
      expect((await post(globalRoutes, validPayload(), { "CF-Connecting-IP": ip })).status).toBe(200);
    }
    const globalBlocked = await post(globalRoutes, validPayload(), { "CF-Connecting-IP": "203.0.113.250" });
    expect(globalBlocked.status).toBe(429);
    expect(Number(globalBlocked.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  it("returns 503 with one bounded notice when mail key or recipient is missing", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.stubEnv("ENTERPRISE_INTEREST_EMAIL", "");
    const routes = createEnterpriseInterestRoutes();

    const first = await post(routes, validPayload({ name: "Private Name", email: "private-sender@example.com" }));
    expect(first.status).toBe(503);
    expect(await first.json()).toEqual({ error: "Not available right now" });

    const second = await post(routes, validPayload({ name: "Private Name", email: "private-sender@example.com" }));
    expect(second.status).toBe(503);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(infoSpy.mock.calls);
    expect(logged).not.toContain("Private Name");
    expect(logged).not.toContain("private-sender@example.com");

    vi.stubEnv("ENTERPRISE_INTEREST_EMAIL", "enterprise@example.com");
    vi.stubEnv("RESEND_API_KEY", "");
    const noKey = await post(createEnterpriseInterestRoutes(), validPayload());
    expect(noKey.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 502 on Resend failure without logging personal data or provider response body", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(new Response("secret provider error: re_leak_marker", { status: 500 }));
    const routes = createEnterpriseInterestRoutes();

    const response = await post(routes, validPayload({
      name: "Secret Submitter",
      email: "secret-submitter@example.com",
      company: "Secret Corp",
      message: "Confidential pipeline details",
    }));

    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body.error).toBeTruthy();
    expect(JSON.stringify(body)).not.toContain("re_leak_marker");

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(errorSpy.mock.calls);
    for (const secret of ["Secret Submitter", "secret-submitter@example.com", "Secret Corp", "Confidential pipeline details", "re_leak_marker"]) {
      expect(logged).not.toContain(secret);
    }

    fetchMock.mockRejectedValueOnce(new Error("socket leak Secret Corp"));
    const networkFailure = await post(createEnterpriseInterestRoutes(), validPayload({ company: "Secret Corp" }));
    expect(networkFailure.status).toBe(502);
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain("Secret Corp");
  });
});
