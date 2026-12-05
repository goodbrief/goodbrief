import type { Auth, UserRecord } from "firebase-admin/auth";
import type { Pool } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { parseTarget, promoteFirstAdmin } from "../promoteFirstAdmin.js";

it("requires exactly one explicit first-admin selector", () => {
  for (const args of [[], ["--force"], ["--uid", ""], ["--email", " "], ["--uid", "a", "--uid", "b"],
    ["--email", "a", "--uid", "b"], ["--uid", "a", "b"], ["--uid", "a", "--unknown"]]) {
    expect(() => parseTarget(args)).toThrow("exactly one");
  }
});

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("first administrator", () => {
  let pool: Pool;
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { pool = db; });
  const account = (uid: string) => ({
    uid, emailVerified: true, disabled: false, email: uid + "@example.com", customClaims: { retained: true },
  } as unknown as UserRecord);
  let users: UserRecord[];
  const directory = {
    getUser: vi.fn<Auth["getUser"]>(), getUserByEmail: vi.fn<Auth["getUserByEmail"]>(),
    listUsers: vi.fn<Auth["listUsers"]>(), setCustomUserClaims: vi.fn<Auth["setCustomUserClaims"]>(),
  };
  const run = (...args: string[]) => promoteFirstAdmin(pool, directory, parseTarget(args));
  const admins = async () => (await pool.query("SELECT user_id FROM user_roles WHERE role='admin' ORDER BY user_id")).rows;
  beforeEach(async () => {
    vi.resetAllMocks();
    users = [account("first"), account("second")];
    directory.getUser.mockImplementation(async uid => users.find(u => u.uid === uid)!);
    directory.getUserByEmail.mockImplementation(async email => users.find(u => u.email === email)!);
    directory.listUsers.mockResolvedValue({ users });
    directory.setCustomUserClaims.mockImplementation(async (uid, claims) => {
      Object.assign(users.find(u => u.uid === uid)!, { customClaims: claims });
    });
    await pool.query("TRUNCATE profiles, user_roles, error_logs CASCADE");
    await pool.query("INSERT INTO profiles (user_id, approval_expires_at) VALUES ('first',now()+interval '24 hours'),('second',now()+interval '24 hours')");
  });

  it("promotes exactly one verified profile by email and a repeat by UID is a no-op", async () => {
    await run("--email", users[0].email!);
    await run("--uid", "first");
    expect(await admins()).toEqual([{ user_id: "first" }]);
    expect(directory.setCustomUserClaims).toHaveBeenCalledExactlyOnceWith("first", { retained: true, admin: true });
    const rows = await pool.query("SELECT user_id,approved,approval_expires_at FROM profiles ORDER BY user_id");
    expect(rows.rows).toEqual([{ user_id: "first", approved: true, approval_expires_at: null },
      { user_id: "second", approved: false, approval_expires_at: expect.any(Date) }]);
    expect((await pool.query("SELECT details FROM error_logs")).rows).toEqual([{ details: {
      audit_id: expect.stringMatching(/^[a-f0-9]{16}$/), forced: false,
    } }]);
  });
  it("refuses a database administrator and allows an explicit additional grant", async () => {
    await pool.query("INSERT INTO user_roles(user_id,role) VALUES ('second','admin')");
    await expect(run("--uid", "first")).rejects.toThrow("already exists");
    expect(await admins()).toEqual([{ user_id: "second" }]);
    await run("--uid", "first", "--force");
    expect(await admins()).toHaveLength(2);
  });
  it("finds a claim-only administrator on a later Firebase page", async () => {
    directory.listUsers.mockResolvedValueOnce({ users: [], pageToken: "next" })
      .mockResolvedValueOnce({ users: [Object.assign(users[1], { customClaims: { admin: true } })] });
    await expect(run("--uid", "first")).rejects.toThrow("already exists");
    expect(directory.listUsers).toHaveBeenLastCalledWith(1000, "next");
    expect(await admins()).toHaveLength(0);
  });
  it("grants nothing if Firebase cannot complete the existing-admin check", async () => {
    directory.listUsers.mockRejectedValueOnce(new Error("Directory unavailable"));
    await expect(run("--uid", "first")).rejects.toThrow();
    expect(await admins()).toHaveLength(0);
    expect(directory.setCustomUserClaims).not.toHaveBeenCalled();
  });
  it("requires force to complete an existing claim-only grant for a pending account", async () => {
    Object.assign(users[0], { customClaims: { admin: true } });
    await expect(run("--uid", "first")).rejects.toThrow("partial administrator grant");
    expect(await admins()).toHaveLength(0);
    expect((await pool.query("SELECT approved FROM profiles WHERE user_id='first'")).rows[0].approved).toBe(false);
  });
  it.each(["unverified", "disabled", "missing profile", "expired", "rejected"])("refuses %s even with force", async kind => {
    if (kind === "unverified") Object.assign(users[0], { emailVerified: false });
    if (kind === "disabled") Object.assign(users[0], { disabled: true });
    if (kind === "missing profile") await pool.query("DELETE FROM profiles WHERE user_id='first'");
    if (kind === "expired") await pool.query("UPDATE profiles SET approval_expires_at=now()");
    if (kind === "rejected") await pool.query("UPDATE profiles SET signup_rejected_at=now()");
    await expect(run("--uid", "first", "--force")).rejects.toThrow();
    expect(await admins()).toHaveLength(0);
    expect(directory.setCustomUserClaims).not.toHaveBeenCalled();
  });
  it("serializes concurrent first grants to different accounts", async () => {
    const results = await Promise.allSettled([run("--uid", "first"), run("--uid", "second")]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(await admins()).toHaveLength(1);
  });
  it("recovers the same grant after a Firebase claim write fails", async () => {
    directory.setCustomUserClaims.mockRejectedValueOnce(new Error("private provider detail"));
    await expect(run("--uid", "first")).rejects.toThrow("database administrator grant is recorded");
    await run("--uid", "first");
    expect(users[0].customClaims).toEqual({ retained: true, admin: true });
    expect((await pool.query("SELECT id FROM error_logs")).rowCount).toBe(1);
  });
});
