import { beforeEach, describe, expect, it, vi } from "vitest";

const verifyGoogleToken = vi.fn();
vi.mock("google-auth-library", async (original) => ({
  ...await original<typeof import("google-auth-library")>(),
  OAuth2Client: class { verifyIdToken(options: unknown) { return verifyGoogleToken(options); } },
}));

const getSecret = vi.fn(async (_name: string) => "");
const verifyIdToken = vi.fn();
const queryOne = vi.fn();
const securityAllowed = vi.fn(async (..._args: unknown[]) => true);
vi.mock("../../lib/accountSecurity.js", async (original) => ({
  ...await original<typeof import("../../lib/accountSecurity.js")>(),
  securitySessionAllowed: (...args: unknown[]) => securityAllowed(...args),
}));

vi.mock("../../lib/secrets.js", () => ({
  getSecret: (name: string) => getSecret(name),
}));

vi.mock("../../lib/firebase.js", () => ({
  getAuth: () => ({ verifyIdToken }),
}));

vi.mock("../../lib/db.js", () => ({
  queryOne: (...args: unknown[]) => queryOne(...args),
}));

const { requireAuth, safeCompare, verifySchedulerOIDC } = await import("../auth.js");

const NEXT_RESULT = Symbol("next");

function context(token: string) {
  const values = new Map<string, unknown>();
  return {
    req: { header: (name: string) => name === "Authorization" ? `Bearer ${token}` : undefined },
    set: (key: string, value: unknown) => values.set(key, value),
    get: (key: string) => values.get(key),
    json: (body: unknown, status: number) => ({ body, status }),
  } as unknown as Parameters<typeof requireAuth>[0];
}

function decoded(uid: string, verified = true) {
  return {
    uid,
    email: `${uid}@example.com`,
    email_verified: verified,
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  getSecret.mockResolvedValue("");
  securityAllowed.mockResolvedValue(true);
});

it("rejects malformed bearer text without comparing unequal byte buffers", () => {
  expect(safeCompare("é", "a")).toBe(false);
  expect(safeCompare("same", "same")).toBe(true);
  expect(safeCompare("same", "Some")).toBe(false);
});

it("verifies Scheduler tokens locally against the original service-account email by default", async () => {
  const project = "example-project";
  const audience = "https://worker.example.com";
  const claims = { aud: audience, iss: "accounts.google.com", email_verified: true,
    email: `goodbrief-api@${project}.iam.gserviceaccount.com`, sub: "fixture-subject",
    exp: Math.floor(Date.now() / 1000) + 300 };
  const token = "fixture.payload.signature";
  const fetch = vi.fn(() => { throw new Error("Token introspection must not run"); });
  vi.stubGlobal("fetch", fetch);
  vi.stubEnv("GCP_PROJECT", project);
  vi.stubEnv("CLOUD_RUN_API_URL", audience);
  try {
    for (const unset of [undefined, ""]) {
      vi.stubEnv("SCHEDULER_SERVICE_ACCOUNT", unset);
      verifyGoogleToken.mockResolvedValueOnce({ getPayload: () => claims });
      expect(await verifySchedulerOIDC(token)).toBe(true);
    }
    expect(verifyGoogleToken).toHaveBeenCalledWith({ idToken: token, audience });
    for (const override of [{ aud: "other" }, { iss: "other" }, { email: "other" },
      { email_verified: false }, { sub: "" }, { exp: 1 }]) {
      verifyGoogleToken.mockResolvedValueOnce({ getPayload: () => ({ ...claims, ...override }) });
      expect(await verifySchedulerOIDC(token)).toBe(false);
    }
    const alternate = `example-scheduler@${project}.iam.gserviceaccount.com`;
    vi.stubEnv("SCHEDULER_SERVICE_ACCOUNT", alternate);
    verifyGoogleToken.mockResolvedValueOnce({ getPayload: () => claims });
    expect(await verifySchedulerOIDC(token)).toBe(false);
    verifyGoogleToken.mockResolvedValueOnce({ getPayload: () => ({ ...claims, email: alternate }) });
    expect(await verifySchedulerOIDC(token)).toBe(true);
    verifyGoogleToken.mockRejectedValueOnce(new Error("Signature verification failed"));
    expect(await verifySchedulerOIDC(token)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    verifyGoogleToken.mockClear();
    expect(await verifySchedulerOIDC("opaque-invalid-bearer")).toBe(false);
    vi.stubEnv("GCP_PROJECT", "");
    expect(await verifySchedulerOIDC(token)).toBe(false);
    vi.stubEnv("GCP_PROJECT", project);
    vi.stubEnv("CLOUD_RUN_API_URL", "");
    expect(await verifySchedulerOIDC(token)).toBe(false);
    expect(verifyGoogleToken).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("rejects an invalid scheduler identity before token verification", async () => {
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    vi.stubEnv("SCHEDULER_SERVICE_ACCOUNT", "scheduler@example.com");
    expect(await verifySchedulerOIDC("fixture.payload.signature")).toBe(false);
    expect(verifyGoogleToken).not.toHaveBeenCalled();
    expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining("SCHEDULER_SERVICE_ACCOUNT: expected ^"));
    expect(diagnostic.mock.calls.flat().join(" ")).not.toContain("scheduler@example.com");
  } finally {
    vi.unstubAllEnvs();
    diagnostic.mockRestore();
  }
});

describe("requireAuth approval boundary", () => {
  it("fails closed on security-state outages without treating a verified user token as Scheduler OIDC", async () => {
    verifyIdToken.mockResolvedValue(decoded("outage-user"));
    queryOne.mockResolvedValue({ approved: true });
    securityAllowed.mockRejectedValueOnce(new Error("security-state outage"));
    const next = vi.fn();
    await expect(requireAuth(context("outage-token"), next)).rejects.toThrow("security-state outage");
    expect(next).not.toHaveBeenCalled();
  });
  it("rechecks MFA on cached tokens so enrollment immediately blocks old password-only sessions", async () => {
    verifyIdToken.mockResolvedValue(decoded("mfa-user"));
    queryOne.mockResolvedValue({ approved: true });
    const next = vi.fn(async () => NEXT_RESULT as unknown as void);
    expect(await requireAuth(context("mfa-cache-token"), next)).toBe(NEXT_RESULT);
    securityAllowed.mockResolvedValue(false);
    expect(await requireAuth(context("mfa-cache-token"), next)).toEqual({
      body: { error: "Additional verification required", code: "MFA_REQUIRED" }, status: 403,
    });
    expect(next).toHaveBeenCalledTimes(1);
    expect(verifyIdToken).toHaveBeenCalledTimes(1);
  });
  it("allows a verified, approved Firebase user", async () => {
    verifyIdToken.mockResolvedValue(decoded("approved-user"));
    queryOne.mockResolvedValue({ approved: true });
    const c = context("approved-token");
    const next = vi.fn(async () => NEXT_RESULT as unknown as void);

    const result = await requireAuth(c, next);

    expect(result).toBe(NEXT_RESULT);
    expect(next).toHaveBeenCalledOnce();
    expect(queryOne).toHaveBeenCalledWith(
      "SELECT approved FROM profiles WHERE user_id = $1",
      ["approved-user"],
    );
  });

  it("rejects a verified but unapproved Firebase user", async () => {
    verifyIdToken.mockResolvedValue(decoded("pending-user"));
    queryOne.mockResolvedValue({ approved: false });
    const c = context("pending-token");
    const next = vi.fn();

    const result = await requireAuth(c, next);

    expect(result).toEqual({
      body: { error: "GoodBrief account approval required" },
      status: 403,
    });
    expect(next).not.toHaveBeenCalled();
  });

  it("rejects a Firebase user with no profile", async () => {
    verifyIdToken.mockResolvedValue(decoded("profileless-user"));
    queryOne.mockResolvedValue(null);
    const c = context("profileless-token");
    const next = vi.fn();

    const result = await requireAuth(c, next);

    expect(result).toEqual({
      body: { error: "GoodBrief account approval required" },
      status: 403,
    });
    expect(next).not.toHaveBeenCalled();
  });

  it("rejects an unverified user before checking approval", async () => {
    verifyIdToken.mockResolvedValue(decoded("unverified-user", false));
    const c = context("unverified-token");
    const next = vi.fn();

    const result = await requireAuth(c, next);

    expect(result).toEqual({ body: { error: "Email not verified" }, status: 403 });
    expect(queryOne).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });
  it("rejects a signed custom identity with no verified-email claim", async () => {
    const token = decoded("email-less-custom-user");
    delete token.email_verified;
    verifyIdToken.mockResolvedValue(token);
    const next = vi.fn();
    expect(await requireAuth(context("email-less-custom-token"), next)).toEqual({ body: { error: "Email not verified" }, status: 403 });
    expect(queryOne).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });
});
