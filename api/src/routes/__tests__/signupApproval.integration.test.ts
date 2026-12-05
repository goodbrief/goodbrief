import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import * as db from "../../lib/db.js";
import { deletionAuditId } from "../../lib/userDeletion.js";
import { authRoutes } from "../auth.js";
import { adminRoutes } from "../admin.js";

const fixture = vi.hoisted(() => ({ pool: null as Pool, verified: true, disabled: false }));
vi.mock("../../lib/db.js", () => ({
  getPool: () => fixture.pool,
  query: (sql: string, args: unknown[]) => fixture.pool.query(sql, args),
  queryOne: async (sql: string, args: unknown[]) => (await fixture.pool.query(sql, args)).rows[0] ?? null,
  queryRows: async (sql: string, args: unknown[]) => (await fixture.pool.query(sql, args)).rows,
}));
const identity = (uid: string) => ({
  uid, email: uid + "@example.com", emailVerified: fixture.verified, disabled: fixture.disabled,
  metadata: { creationTime: "2099-01-01T00:00:00Z" },
});
vi.mock("../../lib/firebase.js", () => ({ getAuth: () => ({
  verifyIdToken: async (token: string) => {
    const uid = token.split("/")[0];
    return { uid, email: identity(uid).email, email_verified: true, exp: Date.now() / 1000 + 3600 };
  },
  getUser: async (uid: string) => identity(uid),
  getUserByEmail: async (email: string) => {
    if (email !== identity("reader").email) throw Object.assign(new Error(), { code: "auth/user-not-found" });
    return identity("reader");
  },
  listUsers: async () => ({ users: [identity("reader")] }),
}) }));
const app = new Hono().route("/auth", authRoutes).route("/admin", adminRoutes);
const referenceToken = "00000000-0000-4000-8000-000000000029";
const send = vi.fn<typeof fetch>();
function decisionFromMail() {
  const { html } = JSON.parse(String(send.mock.lastCall![1].body));
  return new URL(/href="([^"]+\/approve\/[^"]+)"/.exec(html)![1]).pathname.split("/").pop()!;
}
let sequence = 0;
const request = (path: string, uid = "reader", body?: object) => app.request(path, {
  method: body ? "POST" : "GET",
  headers: { Authorization: `Bearer ${uid}/${++sequence}`, "Content-Type": "application/json" },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const approve = (actor = "operator") => request("/admin/approve-signup", actor, { email: identity("reader").email });

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("signup mail and manual approval", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { fixture.pool = db; });
  beforeEach(async () => {
    fixture.verified = true;
    fixture.disabled = false;
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("API_BASE_URL", "https://api.example.com");
    vi.stubEnv("APP_ORIGIN", undefined);
    vi.stubEnv("SIGNUP_DECISION_KEY", randomUUID());
    vi.stubEnv("RESEND_API_KEY", undefined);
    vi.stubEnv("SIGNUP_APPROVAL_EMAIL", "review@example.com");
    vi.stubGlobal("fetch", send.mockReset().mockResolvedValue(new Response()));
    await fixture.pool.query("TRUNCATE profiles, user_roles CASCADE");
    await fixture.pool.query("INSERT INTO profiles (user_id,approved) VALUES ('operator',true),('ordinary',true)");
    await fixture.pool.query("INSERT INTO user_roles (user_id,role) VALUES ('operator','admin')");
    await request("/auth/profile", "reader", { display_name: "Fixture" });
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("sends one decision link and preserves the signup and confirmation mail templates", async () => {
    vi.stubEnv("RESEND_API_KEY", "fixture");
    const state = () => fixture.pool.query("SELECT approval_token_digest, approval_expires_at - created_at = interval '24 hours' AS anchored FROM profiles WHERE user_id='reader'");
    expect((await state()).rows).toEqual([{ approval_token_digest: null, anchored: true }]);
    await Promise.all([request("/auth/approval-status"), request("/auth/approval-status")]);
    expect(send).toHaveBeenCalledTimes(1);
    const token = decisionFromMail();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await state()).rows).toEqual([{ approval_token_digest: createHash("sha256").update(token).digest("hex"), anchored: true }]);
    expect(await (await request("/admin/error-logs?action=list_users", "operator")).json()).not.toHaveProperty("manual_approval");
    expect((await approve()).status).toBe(409);
    expect((await request("/auth/me")).status).toBe(403);
    expect((await app.request("/auth/approve/" + token, { method: "POST" })).status).toBe(200);
    expect((await request("/auth/me")).status).toBe(200);
    for (const path of ["approve", "deny"]) {
      expect(await (await app.request("/auth/" + path + "/" + token, { method: "POST" })).text()).toContain("invalid link");
    }
    expect((await state()).rows[0].approval_token_digest).toBeNull();
    // SHA-256 of the two pre-change JSON request bodies for these synthetic inputs.
    expect(send.mock.calls.map(([url, init]) => {
      expect(url).toBe("https://api.resend.com/emails");
      expect(init.method).toBe("POST");
      expect(init.headers).toMatchObject({ Authorization: "Bearer fixture", "Content-Type": "application/json" });
      const body = String(init.body);
      const sender = /<([^<>\s]+@[^<>\s]+)>/.exec(JSON.parse(body).from)?.[1];
      expect(sender).toBeTruthy();
      // Deployments may substitute the sender address; hash with the public placeholder.
      return createHash("sha256").update(body.replaceAll(token, referenceToken).split(sender!).join("accounts@example.com")).digest("hex");
    })).toEqual([
      "305371e9f31fef63110340a6f0a3c19c14d5c53b8866d65e47fa491a6939d238",
      "076bb736984b826faac7373e635571482baa393bec930ad439b66e0dfb4db04d",
    ]);
  });
  it("retries a failed dispatch after verification without extending expiry", async () => {
    vi.stubEnv("RESEND_API_KEY", "fixture");
    fixture.verified = false;
    await fixture.pool.query("DELETE FROM profiles WHERE user_id='reader'");
    await request("/auth/approval-status");
    expect(send).not.toHaveBeenCalled();
    fixture.verified = true;
    send.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await request("/auth/approval-status");
    const first = decisionFromMail();
    await request("/auth/approval-status");
    expect(send).toHaveBeenCalledTimes(1);
    await fixture.pool.query("UPDATE profiles SET approval_mail_retry_at=now() WHERE user_id='reader'");
    await request("/auth/approval-status");
    expect(decisionFromMail() === first).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("leaves the signup available for dispatch when the signing key is missing", async () => {
    vi.stubEnv("RESEND_API_KEY", "fixture");
    vi.stubEnv("SIGNUP_DECISION_KEY", undefined);
    expect(await (await request("/auth/approval-status", "ordinary")).json()).toMatchObject({ approved: true });
    expect(await (await request("/auth/approval-status")).json()).toMatchObject({ approved: false });
    expect(send).not.toHaveBeenCalled();
    const row = await fixture.pool.query(`SELECT approval_token_digest, approval_mail_attempt
      FROM profiles WHERE user_id='reader'`);
    expect(row.rows).toEqual([{ approval_token_digest: null, approval_mail_attempt: null }]);
    vi.stubEnv("SIGNUP_DECISION_KEY", randomUUID());
    await request("/auth/approval-status");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("commits the decision and releases the profile lock before mail delivery", async () => {
    vi.stubEnv("RESEND_API_KEY", "fixture");
    let committed = false;
    send.mockImplementationOnce(async () => {
      const row = await fixture.pool.query(`SELECT approval_token_digest IS NOT NULL AS ready
        FROM profiles WHERE user_id='reader' FOR UPDATE NOWAIT`);
      committed = row.rows[0].ready;
      return new Response();
    });
    await request("/auth/approval-status");
    expect(committed).toBe(true);
  });

  it.each(["lost acknowledgement", "failed commit"])("recovers the accepted mail after a %s", async failure => {
    vi.stubEnv("RESEND_API_KEY", "fixture");
    // Fail only the commit that records acceptance. The initial claim must survive it.
    if (failure === "failed commit") {
      await fixture.pool.query(`CREATE FUNCTION fixture_ack() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'fixture acknowledgement unavailable'; END $$;
        CREATE CONSTRAINT TRIGGER fixture_ack AFTER UPDATE ON profiles DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW WHEN (NEW.approval_email_sent AND NOT OLD.approval_email_sent)
        EXECUTE FUNCTION fixture_ack()`);
    }
    const accepted = new Set<string>();
    send.mockImplementation(async (_, init) => {
      const key = new Headers(init.headers).get("Idempotency-Key");
      if (key) accepted.add(key);
      if (failure === "lost acknowledgement" && send.mock.calls.length === 1) throw new Error("fixture timeout");
      return new Response();
    });
    try {
      await request("/auth/approval-status");
      const token = decisionFromMail();
      expect(await (await app.request("/auth/approve/" + token)).text()).toContain("<form");
      const pending = await fixture.pool.query(`SELECT approval_mail_attempt::text AS attempt,
        approval_email_sent FROM profiles WHERE user_id='reader'`);
      expect(pending.rows[0].approval_email_sent).toBe(false);
      expect(pending.rows[0].attempt.includes(token)).toBe(false);
    } finally {
      if (failure === "failed commit") {
        await fixture.pool.query("DROP TRIGGER fixture_ack ON profiles; DROP FUNCTION fixture_ack()");
      }
    }
    await fixture.pool.query("UPDATE profiles SET display_name='Updated', approval_mail_retry_at=now() WHERE user_id='reader'");
    vi.stubEnv("RESEND_API_KEY", "rotated-fixture");
    await request("/auth/approval-status");
    expect(send).toHaveBeenCalledTimes(2);
    expect(accepted.size).toBe(1);
    expect(send.mock.calls[0][1].body === send.mock.calls[1][1].body).toBe(true);
    expect((await fixture.pool.query(`SELECT approval_email_sent, approval_mail_attempt, approval_mail_retry_at
      FROM profiles WHERE user_id='reader'`)).rows).toEqual([
      { approval_email_sent: true, approval_mail_attempt: null, approval_mail_retry_at: null },
    ]);
  });

  it("checks expiry and token matching for both decision routes", async () => {
    vi.stubEnv("RESEND_API_KEY", "fixture");
    await request("/auth/approval-status");
    const token = decisionFromMail();
    const checkInvalid = async (input: string) => {
      for (const decision of ["approve", "deny"]) {
        for (const method of ["GET", "POST"]) {
          const res = await app.request("/auth/" + decision + "/" + input, { method });
          expect(await res.text()).toContain("invalid link");
        }
      }
    };
    await checkInvalid(randomUUID());
    const lookup = vi.spyOn(fixture.pool, "query");
    await checkInvalid("bad-format");
    expect(lookup).not.toHaveBeenCalled();
    lookup.mockRestore();
    for (const decision of ["approve", "deny"]) {
      expect(await (await app.request("/auth/" + decision + "/" + token)).text()).toContain("<form");
    }
    await fixture.pool.query("UPDATE profiles SET approval_expires_at=now() WHERE user_id='reader'");
    await checkInvalid(token);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await fixture.pool.query("SELECT approved, signup_rejected_at FROM profiles WHERE user_id='reader'")).rows)
      .toEqual([{ approved: false, signup_rejected_at: null }]);
  });

  it("backfills a mailed UUID and accepts the original link once", async () => {
    vi.stubEnv("RESEND_API_KEY", "fixture");
    const migration = (direction: string) => readFileSync(new URL(
      `../../../../tools/db/migrations/signup-decision-tokens.${direction}.sql`, import.meta.url), "utf8");
    await fixture.pool.query(migration("down"));
    const pending = await fixture.pool.query("SELECT approval_token, approval_email_sent FROM profiles WHERE user_id='reader'");
    expect(pending.rows).toEqual([{ approval_token: expect.any(String), approval_email_sent: false }]);
    const token = randomUUID();
    await fixture.pool.query("UPDATE profiles SET approval_token=$1, approval_email_sent=true WHERE user_id='reader'", [token]);
    await fixture.pool.query(migration("up"));
    const row = await fixture.pool.query(`SELECT approval_token_digest, approval_expires_at = created_at + interval '24 hours' AS anchored
      FROM profiles WHERE user_id='reader'`);
    expect(row.rows).toEqual([{ approval_token_digest: createHash("sha256").update(token).digest("hex"), anchored: true }]);
    const url = "/auth/approve/" + token;
    expect(await (await app.request(url)).text()).toContain("<form");
    expect(await (await app.request(url, { method: "POST" })).text()).toContain("Account Approved");
    expect(await (await app.request(url, { method: "POST" })).text()).toContain("invalid link");
  });
  it("logs a single mail configuration notice across repeated pending checks", async () => {
    const notice = vi.spyOn(console, "info").mockImplementation(() => {});
    await request("/auth/approval-status");
    await request("/auth/approval-status");
    expect(notice).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Signup mail skipped because mail is not configured"));
    const row = await fixture.pool.query("SELECT approved, approval_email_sent FROM profiles WHERE user_id='reader'");
    expect(row.rows).toEqual([{ approved: false, approval_email_sent: false }]);
  });
  it.each([undefined, "", "   "])("keeps signup pending until an admin approves without a Resend key (%j)", async key => {
    vi.stubEnv("RESEND_API_KEY", key);
    expect(await (await request("/auth/approval-status")).json()).toEqual({ approved: false, approval_mail_disabled: true });
    expect((await request("/auth/me")).status).toBe(403);
    expect((await approve("ordinary")).status).toBe(403);
    expect((await approve("reader")).status).toBe(403);
    expect(await (await request("/admin/error-logs?action=list_users", "operator")).json()).toHaveProperty("manual_approval", true);
    expect(await (await approve()).json()).toEqual({ approved: true });
    expect(await (await request("/auth/me")).json()).toMatchObject({ is_admin: false });
    expect((await approve()).status).toBe(409);
    expect(send).not.toHaveBeenCalled();
  });
  it("records a successful profile creation once using its audit reference", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const uid = "new-reader";
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await request("/auth/profile", uid, { display_name: "Sample" })).status).toBe(200);
    }
    expect(log.mock.calls).toEqual([["profile-create", { audit_id: deletionAuditId(uid) }]]);
  });

  it.each(["profile", "approval-status"])("records one creation for overlapping %s requests", async route => {
    const uid = "parallel-reader";
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    let release: () => void;
    const bothInserts = new Promise<void>(resolve => { release = resolve; });
    let attempts = 0;
    vi.spyOn(db, "query").mockImplementation(async (sql, args) => {
      if (sql.includes("INSERT INTO profiles")) {
        if (++attempts === 2) release();
        await bothInserts;
      }
      return fixture.pool.query(sql, args);
    });
    const create = () => request("/auth/" + route, uid, route === "profile" ? {display_name:"Sample"} : undefined);
    const responses = await Promise.all([create(), create()]);
    expect(responses.map(r => r.status)).toEqual([200,200]);
    expect((await fixture.pool.query("SELECT user_id FROM profiles WHERE user_id=$1", [uid])).rows).toHaveLength(1);
    expect(log.mock.calls).toEqual([["profile-create", { audit_id: deletionAuditId(uid) }]]);
  });
  it("permits manual review with an empty approval recipient and still sends the user confirmation", async () => {
    vi.stubEnv("SIGNUP_APPROVAL_EMAIL", "");
    vi.stubEnv("RESEND_API_KEY", "fixture");
    expect(await (await request("/auth/approval-status")).json()).toHaveProperty("approval_mail_disabled", true);
    expect((await approve()).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(send.mock.calls[0][1].body)).to).toEqual([identity("reader").email]);
  });
  it.each(["unverified", "disabled", "expired", "rejected"])("refuses manual approval of a %s signup", async state => {
    if (state === "unverified") fixture.verified = false;
    if (state === "disabled") fixture.disabled = true;
    if (state === "expired") await fixture.pool.query("UPDATE profiles SET approval_expires_at=now() WHERE user_id='reader'");
    if (state === "rejected") await fixture.pool.query("UPDATE profiles SET signup_rejected_at=now() WHERE user_id='reader'");
    expect((await approve()).status).toBe(409);
    expect((await request("/auth/me")).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });
});
