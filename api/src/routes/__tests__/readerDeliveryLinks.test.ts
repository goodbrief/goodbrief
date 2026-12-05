import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MiddlewareHandler } from "hono";
import { queryOne } from "../../lib/db.js";
import { adminIncidentEmail } from "../../lib/adminAlerts.js";
import { logError } from "../../lib/errorLogger.js";
import { processingFailureEmail } from "../../lib/processingFailures.js";
import { reviewEmail } from "../../lib/sourceHealthMaintenance.js";
import { authRoutes } from "../auth.js";
import { digestsRoutes, sendDigestEmail } from "../digests.js";
import { podcastRoutes } from "../podcast.js";

vi.mock("../../lib/db.js", () => ({
  query: vi.fn(), queryOne: vi.fn(), queryRows: async () => [],
}));
vi.mock("../../lib/secrets.js", () => ({ getSecret: async () => "fixture" }));
vi.mock("../../lib/firebase.js", () => ({
  getAuth: () => ({ getUser: async () => ({ disabled: false, emailVerified: true, email: "reader@example.com" }) }),
}));
const episodePrefs = vi.hoisted(() => ({ time_zone: null as string | null, youtube_episode_recap: { emailEnabled:true } }));
vi.mock("../../lib/gemini.js", () => ({
  getUserPrefs: async () => episodePrefs,
}));
vi.mock("../../middleware/auth.js", () => ({
  requireAuth: (async (c, next) => {
    c.set("userId", "fixture-reader");
    await next();
  }) satisfies MiddlewareHandler,
  requireAuthUnverified: vi.fn(), requireCron: vi.fn(),
}));

const hosted = "https://app.goodbrief.co";
const configured = "https://reader.example.com:8443";
const send = vi.fn<typeof fetch>();
function sentMail(): { html: string; text?: string } {
  expect(send).toHaveBeenCalledTimes(1);
  return JSON.parse(String(send.mock.lastCall![1].body));
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each([
  { name: "production defaults", mode: "production", setting: undefined, reader: hosted },
  { name: "development defaults", mode: "development", setting: undefined, reader: hosted },
  { name: "empty APP_ORIGIN", mode: "production", setting: "", reader: hosted },
  { name: "configured APP_ORIGIN", mode: "production", setting: configured + "/", reader: configured },
])("$name", ({ mode, setting, reader }) => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", mode);
    vi.stubEnv("APP_ORIGIN", setting);
    vi.mocked(queryOne).mockReset().mockResolvedValue(null);
    vi.stubGlobal("fetch", send.mockReset().mockResolvedValue(new Response()));
  });

  it("renders the approval confirmation link", async () => {
    const token = randomUUID();
    vi.mocked(queryOne).mockResolvedValue({ user_id: "fixture-reader", approval_token_digest: createHash("sha256").update(token).digest("hex") });
    const response = await authRoutes.request("/approve/" + token, { method: "POST" });
    expect(response.status).toBe(200);
    expect(sentMail().html).toContain(`href="${reader}"`);
  });

  it("renders digest citations, sources, listen link and footer", async () => {
    const external = "https://source.example.com/item";
    await sendDigestEmail("fixture-reader", "morning", "Article [[1]] and external source [[2]]", [
      { ref: 1, articleId: "item/1", title: "Article", source: "Feed", url: external },
      { ref: 2, articleId: "", title: "External", source: "Feed", url: external },
    ], [], new Date(0), {}, "reader@example.com", undefined, undefined, "fixture-digest");
    const mail = sentMail();
    expect(mail.html).toContain(`href="${reader}/?article=item/1"`);
    expect(mail.html).toContain(`href="${reader}/?article=item%2F1"`);
    expect(mail.text).toContain(`[1] Article: ${reader}/?article=item%2F1`);
    expect(mail.html).toContain(`href="${external}"`);
    expect(mail.text).toContain(`[2] External: ${external}`);
    expect(mail.html).toContain(`href="${reader}/?digest=fixture-digest&action=generate-podcast"`);
    expect(mail.html).toContain(`href="${reader}" style="color:#bbb">${new URL(reader).host}</a>`);
  });

  it("renders the episode brief listen link and footer", async () => {
    vi.mocked(queryOne)
      .mockResolvedValueOnce({ id: "item", ai_summary: "Summary", url: "https://source.example.com/episode" })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "fixture-episode" });
    const response = await digestsRoutes.request("/youtube-recap", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ article_id: "item" }),
    });
    expect(response.status).toBe(200);
    const mail = sentMail();
    expect(mail.html).toContain(`href="${reader}/?digest=fixture-episode&action=generate-podcast"`);
    expect(mail.html).toContain(`href="${reader}" style="color:#bbb">${new URL(reader).host}</a>`);
  });

  it("renders the podcast channel and artwork links", async () => {
    vi.mocked(queryOne).mockResolvedValueOnce({ user_id: "fixture-reader" });
    const response = await podcastRoutes.request("/fixture-feed");
    expect(response.status).toBe(200);
    const xml = await response.text();
    expect(xml).toContain(`<link>${reader}</link>`);
    expect(xml).toContain(`<itunes:image href="${reader}/icon-512.png"/>`);
  });

  it("renders the protected admin logs link in HTML and text", () => {
    const mail = adminIncidentEmail({ category: "processing", operation: "fixture", model: "fixture",
      latest_log_id: "log", first_seen: "start", last_seen: "end", attempts: 3, windows: 3 });
    for (const body of [mail.text, mail.html]) expect(body).toContain(`Open protected logs: ${reader}/?panel=admin`);
  });

  it("renders the credential alert link with its trailing slash", async () => {
    await logError({ functionName: "article-chat", userId: "fixture-reader", message: "quota exceeded",
      error: { provider: "gemini", credentialContext: { keySource: "custom", keyId: "own-gemini" } } });
    expect(sentMail().html).toContain(`href="${reader}/">Open GoodBrief</a>`);
  });

  it("renders processing alert destinations in HTML and text", () => {
    for (const [details, path] of [
      [{ story_id: "story/1" }, "/?story=story%2F1&storyTab=activity"],
      [{ article_id: "item/1" }, "/?article=item%2F1"],
      [{ job: "recap:morning" }, "/?view=whatsnew&recapKind=briefings"],
      [{}, "/"],
    ] as const) {
      const mail = processingFailureEmail(details);
      expect(mail.text).toContain(`: ${reader}${path}`);
      expect(mail.html).toContain(`href="${reader}${path.replaceAll("&", "&amp;")}"`);
    }
    const grouped = processingFailureEmail({ failure_group: "fixture" });
    expect(grouped.text).toContain(`Review Source Health: ${reader}/?panel=source-health`);
    expect(grouped.html).toContain(`href="${reader}/?panel=source-health"`);
  });

  it("renders the source-health review link in HTML and text", () => {
    const mail = reviewEmail({ days: 7, feeds: [], work: [], events: [], usage: [],
      stats: { articles: 0, marked_read: 0, recaps: 0 }, settings: { auto_apply: false } });
    expect(mail.text).toContain(`emails: ${reader}/?panel=source-health`);
    expect(mail.html).toContain(`href="${reader}/?panel=source-health"`);
  });
});

it("rejects an invalid APP_ORIGIN before rendering a processing email", () => {
  vi.stubEnv("APP_ORIGIN", "https://reader.example.com/path");
  expect(() => processingFailureEmail({})).toThrow(/Invalid deployment setting APP_ORIGIN: expected an HTTPS origin/);
});

it.each([[null, "Sunday, 8 March 2026"], ["America/New_York", "Saturday, 7 March 2026"]])(
  "keeps the installation episode mail date unless the owner selects a zone (%s)", async (zone, date) => {
    vi.useFakeTimers({toFake:["Date"]});
    try {
      vi.setSystemTime(new Date("2026-03-08T04:30:00Z"));
      episodePrefs.time_zone = zone;
      vi.stubGlobal("fetch", send.mockReset().mockResolvedValue(new Response()));
      vi.mocked(queryOne).mockReset().mockResolvedValueOnce({id:"item",ai_summary:"Summary"})
        .mockResolvedValueOnce(null).mockResolvedValueOnce({id:"episode"});
      const response = await digestsRoutes.request("/youtube-recap", {
        method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({article_id:"item"}),
      });
      expect(response.status).toBe(200);
      expect(sentMail().html).toContain(date);
    } finally {
      episodePrefs.time_zone = null;
      vi.useRealTimers();
    }
  });
