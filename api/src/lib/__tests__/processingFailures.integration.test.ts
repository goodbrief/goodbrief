import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

const state = vi.hoisted(() => ({ pool: null as Pool | null, getUser: vi.fn(), getSecret: vi.fn() }));
vi.mock("../db.js", () => ({
  getPool: () => state.pool,
  query: (sql: string, values?: unknown[]) => state.pool.query(sql, values),
  queryRows: async (sql: string, values?: unknown[]) => (await state.pool.query(sql, values)).rows,
}));
vi.mock("../firebase.js", () => ({ getAuth: () => ({ getUser: state.getUser }) }));
vi.mock("../secrets.js", () => ({ getSecret: state.getSecret }));
import { reportProcessingFailure, resolveProcessingFailure, flushProcessingFailureEmails, type ProcessingFailure } from "../processingFailures.js";

const databaseUrl = process.env.MCP_TEST_DATABASE_URL;
const failure: ProcessingFailure = { userId: "user-1", job: "podcast:episode", articleId: "episode",
  title: "Episode", stage: "Audio transcription", automatic: true, outcome: "retrying",
  error: new Error('xAI STT 400: {"error":"URL returned 403 Forbidden", "private":"secret"}') };

describe.skipIf(!databaseUrl)("processing notification outbox (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (!["localhost", "127.0.0.1"].includes(url.hostname) || url.pathname !== "/mcp_test") throw new Error("Disposable local mcp_test required");
    state.pool = new Pool({ connectionString: databaseUrl, options: "-c search_path=processing_failure_test,public" });
    await state.pool.query(`CREATE SCHEMA processing_failure_test;
      CREATE TABLE processing_failure_test.profiles (user_id text PRIMARY KEY, approved boolean);
      CREATE TABLE processing_failure_test.error_logs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id text, source text, function_name text, level text, message text, details jsonb,
        is_critical boolean, alert_sent_at timestamptz, created_at timestamptz DEFAULT now());`);
  });
  beforeEach(async () => {
    await state.pool.query("TRUNCATE profiles, error_logs; INSERT INTO profiles VALUES ('user-1',true),('user-2',true)");
    state.getUser.mockReset().mockImplementation(async (uid: string) => ({ email: `${uid}@example.invalid`, emailVerified: true }));
    state.getSecret.mockReset().mockResolvedValue("fake-resend-key");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 200 })));
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    if (state.pool) { await state.pool.query("DROP SCHEMA processing_failure_test CASCADE"); await state.pool.end(); }
  });
  const rows = async () => (await state.pool.query("SELECT * FROM error_logs ORDER BY created_at")).rows;

  it("does not persist or email interactive failures", async () => {
    await reportProcessingFailure({ ...failure, automatic: false });
    expect(await rows()).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('sends exactly one recovery only after an owner was alerted about a story',async()=>{
    const story={...failure,job:'story:example',storyId:'example',nextRetryAt:'2026-10-23T07:05:32Z'};
    await reportProcessingFailure(story);
    await Promise.all([resolveProcessingFailure('user-1',story.job),resolveProcessingFailure('user-1',story.job)]);
    const stored=await rows();
    expect(stored).toHaveLength(2);
    expect(stored.map((r)=>r.details.delivery)).toEqual(['resolved','sent']);
    expect(stored[1].details.outcome).toBe('recovered');expect(stored[1].is_critical).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(vi.mocked(fetch).mock.calls[1][1].body as string).subject).toContain('Processing recovered');
  });
  it('does not send a recovery if no story failure was delivered',async()=>{
    vi.mocked(fetch).mockResolvedValue(new Response('failed',{status:503}));
    await reportProcessingFailure({...failure,job:'story:unsent',storyId:'unsent'});
    await resolveProcessingFailure('user-1','story:unsent');
    expect(await rows()).toHaveLength(1);expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('does not retry uncertain email delivery outside the 24h idempotency window',async()=>{
    vi.mocked(fetch).mockResolvedValue(new Response('failed',{status:503}));
    await reportProcessingFailure(failure);
    await state.pool.query("UPDATE error_logs SET created_at=now()-interval '25 hours'");
    await flushProcessingFailureEmails();
    expect(fetch).toHaveBeenCalledTimes(1);expect((await rows())[0].details.delivery).toBe('expired');
  });
  it("sends only to the verified affected owner and persists sanitized evidence", async () => {
    await reportProcessingFailure(failure);
    const stored = (await rows())[0];
    expect(stored.details.delivery).toBe("sent");
    expect(stored.alert_sent_at).toBeInstanceOf(Date);
    expect(JSON.stringify(stored)).not.toContain("secret");
    const request = JSON.parse(vi.mocked(fetch).mock.calls[0][1].body as string);
    expect(request.to).toEqual(["user-1@example.invalid"]);
    expect(request.html).toContain("publisher blocked");
    expect(request.html).toContain("?article=episode");
  });
  it("deduplicates concurrent workers but not different users/items or a final failure", async () => {
    await Promise.all([reportProcessingFailure(failure), reportProcessingFailure(failure)]);
    expect(fetch).toHaveBeenCalledTimes(1);
    await reportProcessingFailure({ ...failure, outcome: "stopped" });
    await reportProcessingFailure({ ...failure, userId: "user-2" });
    await reportProcessingFailure({ ...failure, job: "podcast:other" });
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(await rows()).toHaveLength(4);
  });
  it('groups a confirmed provider/key outage across items, but not owners or final outcomes',async()=>{
    const error={provider:'gemini',status:429,credentialContext:{keyId:'own-gemini',model:'gemini-test'}};
    const same={...failure,error};
    await Promise.all([reportProcessingFailure(same),reportProcessingFailure({...same,job:'youtube:other'})]);
    await flushProcessingFailureEmails();
    const stored=await rows();expect(stored).toHaveLength(2);
    expect(stored.map((r)=>r.details.delivery).sort()).toEqual(['grouped','sent']);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1].body as string).text).toContain('grouped for 24 hours');
    await reportProcessingFailure({...same,userId:'user-2',job:'another-owner'});
    await reportProcessingFailure({...same,job:'youtube:other',outcome:'stopped'});
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it('resolves grouped child items without producing a false group recovery or hiding other items',async()=>{
    const error={provider:'gemini',status:403,credentialContext:{keyId:'own-gemini'}};
    await reportProcessingFailure({...failure,error});
    await reportProcessingFailure({...failure,error,job:'youtube:second'});
    await resolveProcessingFailure('user-1','youtube:second');
    expect((await rows()).filter((r)=>r.details.delivery==='resolved')).toHaveLength(1);
    await reportProcessingFailure({...failure,error,job:'youtube:third'});
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('never suppresses an unresolved item behind a pending group parent that recovered before delivery',async()=>{
    const error={provider:'gemini',status:429,credentialContext:{keyId:'own-gemini'}};
    vi.mocked(fetch).mockResolvedValue(new Response('mail down',{status:503}));
    await reportProcessingFailure({...failure,error});
    await reportProcessingFailure({...failure,error,job:'youtube:still-failing'});
    await resolveProcessingFailure('user-1',failure.job);
    vi.mocked(fetch).mockResolvedValue(new Response('{}',{status:200}));
    await flushProcessingFailureEmails();
    const stored=await rows();
    expect(stored.find((r)=>r.details.job==='youtube:still-failing').details.delivery).toBe('sent');
  });
  it("keeps failed email pending and retries with the same idempotency key", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response("failed", { status: 503 }));
    await reportProcessingFailure(failure);
    expect((await rows())[0].details.delivery).toBe("pending");
    expect((await rows())[0].alert_sent_at).toBeNull();
    await flushProcessingFailureEmails();
    expect((await rows())[0].details.delivery).toBe("sent");
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls[0][1].headers["Idempotency-Key"]).toBe(calls[1][1].headers["Idempotency-Key"]);
  });
  it("rotates failed deliveries so other users are not starved", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response("failed", { status: 503 }));
    await reportProcessingFailure(failure);
    const stored = (await rows())[0];
    expect(stored.details.last_delivery_attempt_at).toBeTruthy();
    await reportProcessingFailure({ ...failure, job: "podcast:new" });
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls[0][1].headers["Idempotency-Key"]).not.toBe(calls[1][1].headers["Idempotency-Key"]);
  });
  it("cancels unsent failures on recovery, scoped to their owner", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response("failed", { status: 503 }));
    await reportProcessingFailure(failure);
    await resolveProcessingFailure("user-2", failure.job);
    expect((await rows())[0].details.delivery).toBe("pending");
    await resolveProcessingFailure("user-1", failure.job);
    await flushProcessingFailureEmails();
    expect((await rows())[0].details.delivery).toBe("resolved");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("supersedes unsent retry notices with the terminal failure", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response("failed", { status: 503 }));
    await reportProcessingFailure(failure);
    await reportProcessingFailure({ ...failure, outcome: "stopped" });
    expect((await rows()).map((r) => r.details.delivery)).toEqual(["superseded", "sent"]);
  });
  it.each(["unapproved", "unverified", "disabled", "deleted"])("does not email %s users or fall back to the administrator", async (kind) => {
    if (kind === "unapproved") await state.pool.query("UPDATE profiles SET approved=false");
    if (kind === "deleted") await state.pool.query("DELETE FROM profiles");
    if (kind === "unverified") state.getUser.mockResolvedValue({ email: "user-1@example.invalid", emailVerified: false });
    if (kind === "disabled") state.getUser.mockResolvedValue({ email: "user-1@example.invalid", emailVerified: true, disabled: true });
    await reportProcessingFailure(failure);
    expect(fetch).not.toHaveBeenCalled();
    expect((await rows())[0].details.delivery).toBe("ineligible");
  });
});
