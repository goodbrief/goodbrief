import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Context, Next } from "hono";

/**
 * Edge gate security tests.
 *
 * The module under test (`../edgeGate.js`) imports:
 *   - getSecret            from "../../lib/secrets.js"   (mocked: known token values)
 *   - safeCompare          from "../auth.js"             (REAL — timing-safe compare)
 *   - verifySchedulerOIDC  from "../auth.js"             (mocked: controllable boolean)
 *
 * vi.mock paths are resolved relative to THIS test file, and vitest dedupes them
 * to the same absolute module the source imports — so "../../lib/secrets.js" and
 * "../auth.js" here line up with edgeGate's "../lib/secrets.js" and "./auth.js".
 */

// Known secret values returned by the mocked getSecret.
const EDGE_TOKEN = "edge-token-abc123";
const CRON_SECRET = "test-cron";

// Default getSecret behaviour. Re-applied in beforeEach so a per-test
// mockImplementation override (the empty-EDGE_TOKEN case) can't leak — note
// vi.clearAllMocks() clears call history but NOT implementations.
const defaultGetSecret = async (name: string): Promise<string> => {
  switch (name) {
    case "EDGE_TOKEN":
      return EDGE_TOKEN;
    case "CRON_SECRET":
      return CRON_SECRET;
    default:
      return "";
  }
};

const getSecret = vi.fn(defaultGetSecret);

vi.mock("../../lib/secrets.js", () => ({
  getSecret: (name: string) => getSecret(name),
}));

// Mock ONLY verifySchedulerOIDC; keep the real safeCompare from auth.ts.
const verifySchedulerOIDC = vi.fn(async (_token: string): Promise<boolean> => false);

vi.mock("../auth.js", async () => {
  // Keep EVERY real export (incl. the genuine timing-safe safeCompare) and
  // override only verifySchedulerOIDC with our controllable vi.fn.
  const actual = await vi.importActual<typeof import("../auth.js")>("../auth.js");
  return {
    ...actual,
    verifySchedulerOIDC: (token: string) => verifySchedulerOIDC(token),
  };
});

// Dynamic import AFTER the mocks + their captured consts are initialized.
// (Matches the repo convention in feeds/__tests__/status.test.ts and
// lib/__tests__/brightdata.test.ts: vi.mock is hoisted, but the `const`
// closures it captures are not — a static import of the module-under-test
// could otherwise evaluate edgeGate's module graph before getSecret /
// verifySchedulerOIDC are assigned.)
const { edgeGate } = await import("../edgeGate.js");
// Real safeCompare, resolved through the partial auth.js mock (importActual
// preserves it), used by the safeCompare describe block below.
const { safeCompare } = await import("../auth.js");

/* ── Fake Hono Context + Next ─────────────────────────────────────────────── */

function makeContext(headers: Record<string, string>) {
  // Hono header lookups are case-insensitive; normalize keys to lowercase.
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;

  const jsonCalls: Array<{ body: unknown; status: number }> = [];

  const c = {
    req: {
      method: "GET",
      url: "https://origin.example.com/api/articles",
      header: (name: string): string | undefined => lower[name.toLowerCase()],
    },
    json: (body: unknown, status: number) => {
      const r = { body, status };
      jsonCalls.push(r);
      return r;
    },
    _jsonCalls: jsonCalls,
  };
  return c as unknown as Context & { _jsonCalls: typeof jsonCalls };
}

function makeNext() {
  return vi.fn<Next>().mockResolvedValue(undefined);
}

beforeEach(() => {
  vi.clearAllMocks();
  getSecret.mockImplementation(defaultGetSecret);
  verifySchedulerOIDC.mockResolvedValue(false);
  vi.stubEnv("EDGE_GATE", "enforce");
});

afterEach(() => vi.unstubAllEnvs());

/* ── safeCompare (real, imported through the partial auth.js mock) ────────── */

describe("safeCompare (real impl from auth.ts via importActual)", () => {
  it("returns true for equal strings", () => {
    expect(safeCompare("hunter2", "hunter2")).toBe(true);
  });

  it("returns false for different-length strings", () => {
    expect(safeCompare("short", "longer-string")).toBe(false);
  });

  it("returns false for same-length-but-different strings", () => {
    // both length 5, differ only in the final byte -> timingSafeEqual returns false
    expect(safeCompare("aaaaa", "aaaab")).toBe(false);
  });

  it("returns true for equal empty strings", () => {
    expect(safeCompare("", "")).toBe(true);
  });
});

/* ── edgeGate ─────────────────────────────────────────────────────────────── */

describe("edgeGate (EDGE_GATE=enforce)", () => {
  it("calls next() when X-Edge-Token matches EDGE_TOKEN", async () => {
    const c = makeContext({ "X-Edge-Token": EDGE_TOKEN });
    const next = makeNext();
    const result = await edgeGate(c, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(result).toBeUndefined();
    expect(c._jsonCalls).toHaveLength(0);
    // EDGE_TOKEN fetched once; bearer path not reached.
    expect(getSecret).toHaveBeenCalledWith("EDGE_TOKEN");
    expect(verifySchedulerOIDC).not.toHaveBeenCalled();
  });

  it("returns 404 when X-Edge-Token is wrong and there is no bearer", async () => {
    const c = makeContext({ "X-Edge-Token": "wrong-token-value" });
    const next = makeNext();
    const result = await edgeGate(c, next);

    expect(next).not.toHaveBeenCalled();
    expect(result).toEqual({ body: { error: "Not found" }, status: 404 });
    expect(c._jsonCalls).toEqual([{ body: { error: "Not found" }, status: 404 }]);
  });

  it("returns 404 when no token and no bearer are present", async () => {
    const c = makeContext({});
    const next = makeNext();
    const result = await edgeGate(c, next);

    expect(next).not.toHaveBeenCalled();
    expect(result).toEqual({ body: { error: "Not found" }, status: 404 });
    // No edge header -> EDGE_TOKEN never fetched.
    expect(getSecret).not.toHaveBeenCalledWith("EDGE_TOKEN");
  });

  it("calls next() for a valid CRON_SECRET bearer (no edge token)", async () => {
    const c = makeContext({ Authorization: `Bearer ${CRON_SECRET}` });
    const next = makeNext();
    const result = await edgeGate(c, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(result).toBeUndefined();
    expect(c._jsonCalls).toHaveLength(0);
    expect(getSecret).toHaveBeenCalledWith("CRON_SECRET");
    // CRON matched first -> OIDC never consulted.
    expect(verifySchedulerOIDC).not.toHaveBeenCalled();
  });

  it("calls next() when verifySchedulerOIDC returns true for the bearer", async () => {
    verifySchedulerOIDC.mockResolvedValue(true);
    const c = makeContext({ Authorization: "Bearer some-google-oidc-jwt" });
    const next = makeNext();
    const result = await edgeGate(c, next);

    expect(verifySchedulerOIDC).toHaveBeenCalledWith("some-google-oidc-jwt");
    expect(next).toHaveBeenCalledTimes(1);
    expect(result).toBeUndefined();
    expect(c._jsonCalls).toHaveLength(0);
  });

  it("returns 404 for a bearer that matches no secret and fails OIDC", async () => {
    verifySchedulerOIDC.mockResolvedValue(false);
    const c = makeContext({ Authorization: "Bearer not-a-real-token" });
    const next = makeNext();
    const result = await edgeGate(c, next);

    expect(verifySchedulerOIDC).toHaveBeenCalledWith("not-a-real-token");
    expect(next).not.toHaveBeenCalled();
    expect(result).toEqual({ body: { error: "Not found" }, status: 404 });
  });

  it("ignores a non-Bearer Authorization header and returns 404", async () => {
    // "Basic ..." does not start with "Bearer " -> bearer branch skipped entirely.
    const c = makeContext({ Authorization: "Basic dXNlcjpwYXNz" });
    const next = makeNext();
    const result = await edgeGate(c, next);

    expect(next).not.toHaveBeenCalled();
    expect(result).toEqual({ body: { error: "Not found" }, status: 404 });
    expect(getSecret).not.toHaveBeenCalledWith("CRON_SECRET");
    expect(verifySchedulerOIDC).not.toHaveBeenCalled();
  });

  it("returns 404 when EDGE_TOKEN secret is empty even though a header is present", async () => {
    // EDGE_TOKEN resolves to "" -> the `edgeToken && safeCompare(...)` guard
    // short-circuits on the falsy secret, so a present (non-empty) header still
    // can't pass the edge branch. Falls through to bearer (none) -> 404.
    getSecret.mockImplementation(async (name: string): Promise<string> =>
      name === "EDGE_TOKEN"
        ? ""
        : name === "CRON_SECRET"
          ? CRON_SECRET
          : "",
    );
    const c = makeContext({ "X-Edge-Token": "something-non-empty" });
    const next = makeNext();
    const result = await edgeGate(c, next);

    expect(getSecret).toHaveBeenCalledWith("EDGE_TOKEN");
    expect(next).not.toHaveBeenCalled();
    expect(result).toEqual({ body: { error: "Not found" }, status: 404 });
  });
});

describe("edgeGate mode selection", () => {
  it.each([undefined, "", "enfroce"])("enforces in production when EDGE_GATE is %s", async (mode) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("EDGE_GATE", mode);
    const next = makeNext();
    expect(await edgeGate(makeContext({}), next)).toEqual({ body: { error: "Not found" }, status: 404 });
    expect(next).not.toHaveBeenCalled();
    await edgeGate(makeContext({ "X-Edge-Token": EDGE_TOKEN }), next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it.each(["development", "test"])("allows direct access with EDGE_GATE unset in %s", async (env) => {
    vi.stubEnv("NODE_ENV", env);
    vi.stubEnv("EDGE_GATE", undefined);
    const c = makeContext({}); // no tokens at all
    const next = makeNext();
    const result = await edgeGate(c, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(result).toBeUndefined();
    // Dormant: short-circuits before touching secrets or OIDC.
    expect(getSecret).not.toHaveBeenCalled();
    expect(verifySchedulerOIDC).not.toHaveBeenCalled();
    expect(c._jsonCalls).toHaveLength(0);
  });

  it("honors explicit monitor mode in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("EDGE_GATE", "monitor");
    const c = makeContext({ "X-Edge-Token": "anything" });
    const next = makeNext();
    const result = await edgeGate(c, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(result).toBeUndefined();
    expect(getSecret).not.toHaveBeenCalled();
  });
});
