import type { UserPreferences } from "../../lib/userPreferences.js";
import type { Context, Next } from "hono";
// Exercise prompt routing independently of the installation's editorial defaults.
vi.mock("../../adapters/registered.js", () => ({
  adapters: [{ suppliedPhotos: { section: "sample_gallery", fallbackTitle: "Photo" }, recapRules: [{ heading: "VISUAL SOURCES", prompt: "Include the referenced image.",
    matches: (a: { recap_section?: string }) => a.recap_section === "sample_gallery" }] }],
}));
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ prefs: {} as UserPreferences, cron: false, historyError: false }));
vi.mock("../../middleware/auth.js", () => ({ requireAuth: async (c: Context, next: Next) => {
  c.set("userId", "alice"); c.set("userEmail", "alice@example.test"); c.set("isCron", state.cron); await next();
} }));
vi.mock("../../lib/db.js", () => ({ query: vi.fn(), queryRows: vi.fn(), queryOne: vi.fn() }));
vi.mock("../../lib/gemini.js", () => ({ getUserPrefs: vi.fn(async () => state.prefs), getModelPref: vi.fn() }));
vi.mock("../../lib/llm.js", () => ({ callLLM: vi.fn(async () => ({ text: "- 📰 **Update:** Decision is now in force [[1]]." })) }));
vi.mock("../../lib/processingFailures.js", () => ({ flushProcessingFailureEmails: vi.fn(), reportProcessingFailure: vi.fn(), resolveProcessingFailure: vi.fn() }));
vi.mock("../../lib/errorLogger.js", () => ({ logError: vi.fn() }));
vi.mock("../../lib/adminAlerts.js", () => ({ evaluateAdminAlerts: vi.fn() }));
vi.mock("../../lib/imageCache.js", async importOriginal => ({ ...await importOriginal<typeof import("../../lib/imageCache.js")>(), cacheImageViaDirectFetch: vi.fn(async () => "https://api-app.goodbrief.co/api/storage/cached-image/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg") }));
vi.mock("../../lib/secrets.js", () => ({ getSecret: vi.fn(async () => "fixture-mail-key") }));
vi.mock("../../recapModules/service.js", () => ({
  listEditions: async () => Object.entries(state.prefs.recaps).map(([key, cfg]) => ({
    key, id: key, label: key, enabled: true, schedule: {hour: 7, days: []},
    deduplicate: cfg.deduplicate, email_enabled: cfg.emailEnabled,
  })),
  listModules: async (_owner: string, key: string) => [
    {key: "main", kind: "prose", renderer: "prose_sections", enabled: true, always_include: true,
      prompt_snippet: state.prefs.recaps[key].customPrompt, inputs: {sources: {}, require_summary: false}},
    {key: "photos", title: "Photos", enabled: true, kind: "images", renderer: "image_gallery", prompt_snippet: "VISUAL SOURCES",
      inputs: {sources: {feed_types: ["agent_news"]}}, image_selector: {from: ["supplied_photo_urls"], mode: "gallery", max_per_item: 1, max_total: 4, dedupe: "url"}},
  ],
}));
import { digestsRoutes } from "../digests.js";
import { query, queryOne, queryRows } from "../../lib/db.js";
import { callLLM } from "../../lib/llm.js";
import { reportProcessingFailure } from "../../lib/processingFailures.js";

const article = { id: "article", title: "Decision takes effect", feed_type: "rss", feed_id: "feed", feed_title: "News", content: "The previously announced decision is now in force.", url: "https://news.test/new", published_at: "2026-10-29T05:00:00Z" };
beforeEach(() => {
  vi.clearAllMocks(); state.cron = false; state.historyError = false;
  state.prefs = { recaps: { morning: { enabled: true, deduplicate: true, customPrompt: "Custom news format", emailEnabled: false }, evening: { enabled: true, deduplicate: false } } };
  vi.mocked(queryRows).mockImplementation(async (sql, args) => {
    if (sql.includes("FROM articles a")) return args?.[3] === false ? [article] : [];
    if (state.historyError) throw new Error("history database timeout");
    return [{ id: "last-evening", digest_type: "evening", created_at: "2026-10-28T16:05:00Z", content: JSON.stringify({ text: "A decision was announced [[1]].", refs: [{ title: "Not covered candidate" }] }) }];
  });
  vi.mocked(queryOne).mockImplementation(async sql => sql.includes("INSERT INTO digests") ? { id: "new-recap" }
    : sql.includes("SET recap_generation_state") ? { user_id: "alice",state:{checkpoint:{},attempt:1} } : null);
});
const run = (body: Record<string, unknown> = {}) => digestsRoutes.request("/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ digestType: "morning", force: true, ...body }) });
afterEach(() => vi.unstubAllGlobals());

describe("cross-recap comparison uses the shared generation path", () => {
  it("carries an opted-in Agent News post's actual photo into saved refs and the New Cars prompt", async () => {
    const car = { ...article, title: "2026 Volkswagen T-Roc Hybrid", feed_type: "agent_news", feed_title: "NetCarShow on X", recap_section: "sample_gallery", image_url: null,
      published_at: new Date("2026-10-28T12:00Z"), saved_at: new Date("2026-10-29T05:59:00Z"),
      content: "2026 Volkswagen T-Roc Hybrid\n![T-Roc Hybrid](https://pbs.twimg.com/media/HWyR5s1WEAAw4n2.jpg)" };
    vi.mocked(queryRows).mockImplementation(async (sql, args) => sql.includes("FROM articles a") ? (args?.[3] === false ? [car] : []) : []);
    vi.mocked(callLLM).mockImplementationOnce(async request => {
      const input = await request.prepareTextInput!({ model: request.model, keyId: "own-gemini", inputLimit: 1048576, outputLimit: 65536,
        measure: async value => ({ tokens: Math.ceil(JSON.stringify(value).length / 4), method: "provider" }) });
      expect(input.messages[0].content).toContain("Published: 2026-10-28T12:00:00.000Z");
      expect(input.messages[0].content).toContain("Received by GoodBrief: 2026-10-29T05:59:00.000Z");
      return { text: "**🚗 New Cars**\n- 🚗 **Volkswagen T-Roc Hybrid** [[1]]." };
    });
    expect(await (await run()).json()).toMatchObject({ results: [{ status: "ok", articleCount: 1 }] });
    expect(vi.mocked(callLLM).mock.calls[0][0].system).toContain("VISUAL SOURCES");
    expect(vi.mocked(callLLM).mock.calls[0][0].system).toContain("AGENT NEWS TIMESTAMPS");
    expect(vi.mocked(callLLM).mock.calls[0][0].prepareTextInput).toBeDefined();
    const insert = vi.mocked(queryOne).mock.calls.find(([sql]) => sql.includes("INSERT INTO digests"))!;
    expect(JSON.parse(insert[1]![2] as string).refs[0]).toMatchObject({ gallery: [{ url: expect.stringContaining("/api/storage/cached-image/"), alt: "T-Roc Hybrid" }] });
  });
  it('repairs empty output once, but preserves a real provider failure from the repair attempt',async()=>{
    vi.mocked(callLLM).mockResolvedValueOnce({text:'',finishReason:'STOP'}).mockRejectedValueOnce(Object.assign(new Error('Gemini rejected access'),{provider:'gemini',status:403}));
    expect(await(await run()).json()).toMatchObject({results:[{status:'error',error:'Recap repair failed; see the recorded provider diagnostic'}]});
    expect(vi.mocked(callLLM).mock.calls[1][0].system).toContain('OUTPUT REPAIR');
    expect(reportProcessingFailure).toHaveBeenCalledWith(expect.objectContaining({error:expect.objectContaining({status:403}),diagnostics:expect.objectContaining({provider:'gemini',httpStatus:403})}));
    expect(vi.mocked(queryOne).mock.calls.some(([sql])=>sql.includes('INSERT INTO digests'))).toBe(false);
  });
  it('does not repeat a content-blocked empty response or publish it as success',async()=>{
    vi.mocked(callLLM).mockResolvedValueOnce({text:'',finishReason:'SAFETY'});
    expect(await(await run()).json()).toMatchObject({results:[{status:'error'}]});
    expect(callLLM).toHaveBeenCalledTimes(1);
    expect(reportProcessingFailure).toHaveBeenCalledWith(expect.objectContaining({diagnostics:expect.objectContaining({code:'provider_content_block'})}));
  });
  it("supplies complete briefs and stores the actual input coverage alongside unchanged refs and history", async () => {
    const magazine = { ...article, id: "magazine", feed_type: "publication", content: "RAW_PDF_NOT_RECAP_INPUT",
      ai_summary: "Complete magazine detail ".repeat(1500) + "MAGAZINE_TAIL" };
    const podcast = { ...article, id: "podcast", feed_type: "podcast", podcast_transcript_status: "complete",
      ai_summary: "Complete episode detail ".repeat(600) + "PODCAST_TAIL" };
    vi.mocked(queryRows).mockImplementation(async (sql, args) => sql.includes("FROM articles a") ? (args?.[3] === false ? [magazine, podcast] : []) : []);
    vi.mocked(callLLM).mockImplementationOnce(async request => {
      const prepared = await request.prepareTextInput!({ model: request.model, keyId: "own-gemini", inputLimit: 1048576, outputLimit: 65536,
        measure: async input => ({ tokens: Math.ceil(JSON.stringify(input).length / 4), method: "provider" }) });
      expect(prepared.messages[0].content).toContain("MAGAZINE_TAIL");
      expect(prepared.messages[0].content).toContain("PODCAST_TAIL");
      expect(prepared.messages[0].content).not.toContain("RAW_PDF_NOT_RECAP_INPUT");
      return { text: "- 📰 Finding [[2]].", inputBudget: prepared.metadata, finishReason: "STOP" };
    });
    expect(await (await run()).json()).toMatchObject({ results: [{ status: "ok", articleCount: 2 }] });
    const insert = vi.mocked(queryOne).mock.calls.find(([sql]) => sql.includes("INSERT INTO digests"))!;
    expect(JSON.parse(insert[1]![2] as string)).toMatchObject({ finish_reason: "STOP", input_budget: { source_count: 2, condensed_count: 0 },
      refs: [{ articleId: "magazine", ref: 1 }, { articleId: "podcast", ref: 2 }] });
  });
  it("does not publish or email a nonempty recap stopped at the output limit", async () => {
    vi.mocked(callLLM).mockResolvedValueOnce({ text: "Truncated briefing", finishReason: "MAX_TOKENS" });
    expect(await (await run()).json()).toMatchObject({ results: [{ status: "error" }] });
    expect(vi.mocked(queryOne).mock.calls.some(([sql]) => sql.includes("INSERT INTO digests"))).toBe(false);
    expect(reportProcessingFailure).toHaveBeenCalled();
  });
  it.each([false, true])("applies to manual/forced and cron runs (cron=%s), preserves custom format and current refs", async cron => {
    state.cron = cron;
    const response = await run({ userId: "alice" });
    expect(await response.json()).toMatchObject({ results: [{ status: "ok" }] });
    expect(callLLM).toHaveBeenCalledTimes(1);
    const request = vi.mocked(callLLM).mock.calls[0][0];
    expect(request.system).toContain("Custom news format");
    expect(request.system).toContain("CROSS-RECAP NOVELTY CHECK");
    expect(request.system).toContain("**Update:**");
    expect(request.messages[0].content).toContain("Decision takes effect");
    expect(request.messages[0].content).toContain("A decision was announced");
    expect(request.messages[0].content).not.toContain("Not covered candidate");
    expect(request.userId).toBe("alice");
    expect(request.executionMode).toBe(cron ? "automatic" : "interactive");
    expect(request.longRunning).toBe(true);
    expect(request.signal).toBeInstanceOf(AbortSignal);
    const insert = vi.mocked(queryOne).mock.calls.find(([sql]) => sql.includes("INSERT INTO digests"))!;
    const saved = JSON.parse(insert[1]![2] as string);
    expect(saved.text).toContain("**Update:**");
    expect(saved.refs).toMatchObject([{ articleId: "article", ref: 1 }]);
    expect(saved.deduplication).toMatchObject({ enabled: true, compared_recaps: [{ recap_id: "last-evening" }] });
    expect(insert[0]).toContain("WITH active AS");
    const release=vi.mocked(queryOne).mock.calls.find(([sql])=>sql.includes('SET recap_generation_state=CASE'))!;
    expect(release[0]).toContain("->>'token'=$3");expect(release[1]?.[0]).toBe('alice');
  });
  it.each([false, undefined])("leaves disabled/unset preferences unchanged (%s)", async deduplicate => {
    state.prefs.recaps.morning.deduplicate = deduplicate;
    await run();
    expect(vi.mocked(queryRows).mock.calls.every(([sql]) => !sql.includes("FROM digests"))).toBe(true);
    expect(vi.mocked(callLLM).mock.calls[0][0].system).not.toContain("CROSS-RECAP NOVELTY CHECK");
    const insert = vi.mocked(queryOne).mock.calls.find(([sql]) => sql.includes("INSERT INTO digests"))!;
    expect(JSON.parse(insert[1]![2] as string).deduplication).toBeUndefined();
  });
  it("reads only the authenticated owner's history, never the supplied manual body owner", async () => {
    await run({ userId: "bob" });
    const history = vi.mocked(queryRows).mock.calls.find(([sql]) => sql.includes("FROM digests"))!;
    expect(history[1]![0]).toBe("alice");
  });
  it("honors evening independently and excludes ad-hoc/custom/episode recaps", async () => {
    await run({ digestType: "evening" });
    expect(vi.mocked(queryRows).mock.calls.some(([sql]) => sql.includes("FROM digests"))).toBe(false);
    vi.clearAllMocks();
    await run({ customPrompt: "Research this topic" });
    expect(vi.mocked(queryRows).mock.calls.some(([sql]) => sql.includes("FROM digests"))).toBe(false);
  });
  it("reports a failed comparison rather than publishing as if it passed", async () => {
    state.historyError = true;
    expect(await (await run()).json()).toMatchObject({ results: [{ status: "error" }] });
    expect(callLLM).not.toHaveBeenCalled();
    expect(vi.mocked(queryOne).mock.calls.some(([sql]) => sql.includes("INSERT INTO digests"))).toBe(false);
    expect(reportProcessingFailure).toHaveBeenCalled();
  });
  it("skips a concurrent daily generation before spending quota even when force is true", async () => {
    vi.mocked(queryOne).mockImplementation(async sql=>sql.includes('SELECT recap_generation_state')?{state:{until:new Date(Date.now()+60_000).toISOString()}}:null);
    expect(await (await run()).json()).toMatchObject({ results: [{ status: "running", reason: "Recap generation in progress or waiting for bounded retry" }] });
    expect(callLLM).not.toHaveBeenCalled();
    expect(queryRows).not.toHaveBeenCalled();
    expect(reportProcessingFailure).not.toHaveBeenCalled();
  });
  it("uses one stable per-published-recap idempotency key for email", async () => {
    const send = vi.fn(async (_url: string, _options: { body?: string }) => new Response('{"id":"mail"}', { status: 200 }));
    vi.stubGlobal("fetch", send);
    state.prefs.recaps.morning.emailEnabled = true;
    expect(await (await run()).json()).toMatchObject({ results: [{ status: "ok" }] });
    expect(send).toHaveBeenCalledWith("https://api.resend.com/emails", expect.objectContaining({ headers: expect.objectContaining({ "Idempotency-Key": "goodbrief-recap:new-recap" }) }));
    expect(JSON.parse(send.mock.calls[0][1]!.body as string).subject).toMatch(/^\[Test\]/);
  });
  it("cannot email after a stale worker loses its publication fence", async () => {
    const send = vi.fn(); vi.stubGlobal("fetch", send);
    state.prefs.recaps.morning.emailEnabled = true;
    vi.mocked(queryOne).mockImplementation(async sql => sql.includes("SET recap_generation_state") ? { user_id: "alice" } : null);
    expect(await (await run()).json()).toMatchObject({ results: [{ status: "error" }] });
    expect(send).not.toHaveBeenCalled();
  });
});
