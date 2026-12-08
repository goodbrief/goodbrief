import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  getSecret: vi.fn(),
  getUser: vi.fn(),
}));

vi.mock("../db.js", () => ({ query: mocks.query, queryOne: mocks.queryOne }));
vi.mock("../secrets.js", () => ({ getSecret: mocks.getSecret }));
vi.mock("../firebase.js", () => ({ getAuth: () => ({ getUser: mocks.getUser }) }));
vi.mock('../adminAlerts.js',()=>({evaluateAdminAlerts:vi.fn()}));

import { logError } from "../errorLogger.js";

function quotaError(keySource: "custom" | "free", keyId: string) {
  return Object.assign(new Error("Gemini error 429: quota exceeded"), {
    provider: "gemini",
    credentialContext: {
      userId: "user-1",
      keySource,
      keyId,
      model: "gemini-3.6-flash",
      feature: "youtube-summary",
    },
  });
}

describe("credential-aware critical alerts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSecret.mockResolvedValue("resend-test-key");
    mocks.getUser.mockResolvedValue({ email: "reader@example.com", displayName: "Reader" });
    mocks.queryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT display_name")) return { display_name: "Reader" };
      return null;
    });
    mocks.query.mockResolvedValue({ rowCount: 1, rows: [] });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 200 })));
  });

  it("sends a user-owned key failure to that user without exposing the key value", async () => {
    const error = quotaError("custom", "own-gemini");
    await logError({
      source: "cron",
      functionName: "fetch-youtube-summary",
      userId: "user-1",
      message: error.message,
      error,
    });

    const request = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1].body));
    expect(request.to).toEqual(["reader@example.com"]);
    expect(request.subject).toContain("Gemini quota reached");
    expect(request.html).toContain("youtube-summary");
    expect(request.html).not.toContain("resend-test-key");
    expect(mocks.queryOne).toHaveBeenCalledWith(expect.stringContaining("alert_scope"), [
      expect.any(String), "quota_exceeded", "user:user-1:own-gemini",
    ]);

    const stored = JSON.parse(mocks.query.mock.calls[0][1][5]);
    expect(stored).toMatchObject({
      key_source: "custom",
      key_id: "own-gemini",
      alert_target: "user",
      affected_user_email: "reader@example.com",
    });
  });

  it("does not send hourly owner emails for unknown or historical shared credentials", async () => {
    const error = quotaError("free", "shared-free-gemini");
    await logError({
      source: "cron",
      functionName: "fetch-youtube-summary",
      userId: "user-1",
      message: error.message,
      error,
    });

    expect(fetch).not.toHaveBeenCalled();
  });

  it('never forwards a user-owned failure to the administrator if user lookup fails',async()=>{
    mocks.getUser.mockRejectedValue(new Error('Firebase unavailable'));
    const error=quotaError('custom','own-gemini');
    await logError({source:'cron',functionName:'fetch-youtube-summary',userId:'user-1',message:error.message,error});
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.parse(mocks.query.mock.calls[0][1][5]).admin_signal).toBeUndefined();
  });

  it("sends an invalid user-owned API key alert to the affected user", async () => {
    const error = Object.assign(new Error("Gemini error 400: API_KEY_INVALID"), {
      provider: "gemini",
      credentialContext: {
        userId: "user-1",
        keySource: "custom",
        keyId: "own-gemini-grounding",
        model: "gemini-3.6-flash",
        feature: "article-chat",
      },
    });
    await logError({
      source: "api",
      functionName: "article-ai-chat",
      userId: "user-1",
      message: error.message,
      error,
    });

    const request = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1].body));
    expect(request.to).toEqual(["reader@example.com"]);
    expect(request.subject).toContain("API key needs attention");
    expect(request.html).not.toContain("API_KEY_INVALID");
  });

  it("emails the affected user when an automatic run has no saved provider key", async () => {
    const error = Object.assign(new Error("Firecrawl requires your own API key"), {
      name: "FirecrawlKeyRequiredError",
      provider: "firecrawl",
      credentialContext: {
        userId: "user-1",
        keySource: "custom",
        keyId: "own-firecrawl",
        feature: "crawler-fetch",
      },
    });
    await logError({
      source: "cron",
      functionName: "sync-all-feeds",
      userId: "user-1",
      message: error.message,
      error,
    });

    const request = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1].body));
    expect(request.to).toEqual(["reader@example.com"]);
    expect(request.subject).toContain("Firecrawl credential missing");
    expect(request.html).toContain("crawler-fetch");
    expect(mocks.queryOne).toHaveBeenCalledWith(expect.stringContaining("alert_scope"), [
      expect.any(String), "api_key_missing", "user:user-1:own-firecrawl",
    ]);
  });

  it("escapes HTML metacharacters in provider, feature and model and strips newlines from subject", async () => {
    const error = Object.assign(new Error("Gemini error 429: quota exceeded"), {
      provider: 'custom<"provider">\r\nBcc:other@example.com',
      credentialContext: {
        userId: "user-1",
        keySource: "custom",
        keyId: "own-custom",
        model: 'model-"1"<img src=x>',
        feature: 'sync-"feed"<script>x</script>',
      },
    });
    await logError({
      source: "cron",
      functionName: "sync-all-feeds",
      userId: "user-1",
      message: error.message,
      error,
    });

    const request = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1].body));
    expect(request.subject).not.toMatch(/[\r\n]/);
    expect(request.html).not.toContain("<script>");
    expect(request.html).not.toContain("<img");
    expect(request.html).toContain("custom&lt;&quot;provider&quot;&gt;");
    expect(request.html).toContain("sync-&quot;feed&quot;&lt;script&gt;x&lt;/script&gt;");
    expect(request.html).toContain("model-&quot;1&quot;&lt;img src=x&gt;");
  });
});
