import { createHash } from "node:crypto";
import { Hono } from "hono";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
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
const token = "00000000-0000-4000-8000-000000000029";
const send = vi.fn<typeof fetch>();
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
    vi.stubEnv("RESEND_API_KEY", undefined);
    vi.stubEnv("SIGNUP_APPROVAL_EMAIL", "review@example.com");
    vi.stubGlobal("fetch", send.mockReset().mockResolvedValue(new Response()));
    await fixture.pool.query("TRUNCATE profiles, user_roles CASCADE");
    await fixture.pool.query("INSERT INTO profiles (user_id,approved) VALUES ('operator',true),('ordinary',true)");
    await fixture.pool.query("INSERT INTO user_roles (user_id,role) VALUES ('operator','admin')");
    await request("/auth/profile", "reader", { display_name: "Fixture" });
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("sends both original signup messages byte for byte with existing mail settings", async () => {
    vi.stubEnv("RESEND_API_KEY", "fixture");
    await fixture.pool.query("UPDATE profiles SET approval_token=$1 WHERE user_id='reader'", [token]);
    expect(await (await request("/auth/approval-status")).text()).toBe('{"approved":false}');
    expect(await (await request("/auth/approval-status")).text()).toBe('{"approved":false}');
    expect(await (await request("/admin/error-logs?action=list_users", "operator")).json()).not.toHaveProperty("manual_approval");
    expect((await approve()).status).toBe(409);
    expect((await request("/auth/me")).status).toBe(403);
    expect((await app.request("/auth/approve/" + token, { method: "POST" })).status).toBe(200);
    expect((await request("/auth/me")).status).toBe(200);
    // SHA-256 of the two pre-change JSON request bodies for these synthetic inputs.
    expect(send.mock.calls.map(([url, init]) => {
      expect(url).toBe("https://api.resend.com/emails");
      expect(init.method).toBe("POST");
      expect(init.headers).toEqual({ Authorization: "Bearer fixture", "Content-Type": "application/json" });
      const body = String(init.body);
      const sender = /<([^<>\s]+@[^<>\s]+)>/.exec(JSON.parse(body).from)?.[1];
      expect(sender).toBeTruthy();
      // Deployments may substitute the sender address; hash with the public placeholder.
      return createHash("sha256").update(body.split(sender!).join("accounts@example.com")).digest("hex");
    })).toEqual([
      "305371e9f31fef63110340a6f0a3c19c14d5c53b8866d65e47fa491a6939d238",
      "076bb736984b826faac7373e635571482baa393bec930ad439b66e0dfb4db04d",
    ]);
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
    if (state === "expired") await fixture.pool.query("UPDATE profiles SET created_at=now()-interval '25 hours' WHERE user_id='reader'");
    if (state === "rejected") await fixture.pool.query("UPDATE profiles SET signup_rejected_at=now() WHERE user_id='reader'");
    expect((await approve()).status).toBe(409);
    expect((await request("/auth/me")).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });
});
