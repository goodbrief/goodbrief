import type { Auth, UserRecord } from "firebase-admin/auth";
import type { Pool } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { parseResetTarget, resetAccountSecurity } from "../resetAccountSecurity.js";

it("requires confirmation and exactly one unambiguous selector", () => {
  for (const args of [[], ["--confirm"], ["--uid", "first"], ["--email", " ", "--confirm"],
    ["--uid", "first", "--email", "second@example.com", "--confirm"], ["--uid", "first", "--uid", "first", "--confirm"],
    ["--uid", "first", "--confirm", "--force"], ["--uid", "first", "--confirm", "--confirm"]]) {
    expect(() => parseResetTarget(args)).toThrow("exactly one");
  }
});

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("operator account security reset", () => {
  let pool: Pool;
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { pool = db; });
  const auth = {
    getUser: vi.fn<Auth["getUser"]>(), getUserByEmail: vi.fn<Auth["getUserByEmail"]>(),
    updateUser: vi.fn<Auth["updateUser"]>(), revokeRefreshTokens: vi.fn<Auth["revokeRefreshTokens"]>(),
  };
  const run = (...args: string[]) => resetAccountSecurity(pool, auth, parseResetTarget(args));
  const rows = async (uid: string) => (await pool.query(`SELECT
    (SELECT count(*) FROM auth_passkeys WHERE user_id=$1)::int AS keys,
    (SELECT count(*) FROM auth_totp_factors WHERE user_id=$1)::int AS totp,
    (SELECT count(*) FROM auth_security_challenges WHERE user_id=$1)::int AS challenges`, [uid])).rows[0];
  beforeEach(async () => {
    vi.resetAllMocks();
    const account = { uid: "first", multiFactor: { enrolledFactors: [{ uid: "native" }] } } as unknown as UserRecord;
    auth.getUser.mockResolvedValue(account);
    auth.getUserByEmail.mockResolvedValue(account);
    auth.updateUser.mockImplementation(async () => {
      account.multiFactor!.enrolledFactors.splice(0);
      return account;
    });
    await pool.query(`TRUNCATE profiles CASCADE;
      INSERT INTO profiles(user_id) VALUES ('first'), ('second');
      INSERT INTO auth_passkeys(id,user_id,credential_id,public_key,name) SELECT gen_random_uuid(),user_id,user_id,'fixture','Key' FROM profiles;
      INSERT INTO auth_totp_factors(user_id,factor_uid) SELECT user_id,'native' FROM profiles;
      INSERT INTO auth_security_challenges(id,user_id,kind,challenge,expires_at)
        SELECT gen_random_uuid(),user_id,'totp-enroll','fixture',now() FROM profiles`);
  });

  it("clears only the selected account, revokes its sessions and reports counts", async () => {
    expect(await run("--email", "first@example.com", "--confirm")).toEqual({ passkeys: 1, trustedTotp: 1, challenges: 1, nativeFactors: 1 });
    expect(auth.updateUser).toHaveBeenCalledExactlyOnceWith("first", { multiFactor: { enrolledFactors: null } });
    expect(auth.revokeRefreshTokens).toHaveBeenCalledExactlyOnceWith("first");
    expect(await rows("first")).toEqual({ keys: 0, totp: 0, challenges: 0 });
    expect(await rows("second")).toEqual({ keys: 1, totp: 1, challenges: 1 });
    expect(await run("--uid", "first", "--confirm")).toEqual({ passkeys: 0, trustedTotp: 0, challenges: 0, nativeFactors: 0 });
  });

  it("requires an existing local profile before clearing native factors", async () => {
    await pool.query("DELETE FROM profiles WHERE user_id='first'");
    await expect(run("--uid", "first", "--confirm")).rejects.toThrow("existing profile");
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("keeps application protection if Firebase still reports factors", async () => {
    auth.updateUser.mockResolvedValueOnce(await auth.getUser("first"));
    await expect(run("--uid", "first", "--confirm")).rejects.toThrow("could not be verified");
    expect(await rows("first")).toEqual({ keys: 1, totp: 1, challenges: 1 });
    expect(auth.revokeRefreshTokens).not.toHaveBeenCalled();
  });

  it.each(["updateUser", "revokeRefreshTokens"] as const)("retains SQL trust and can retry after %s fails", async step => {
    auth[step].mockRejectedValueOnce(new Error("fixture failure"));
    await expect(run("--uid", "first", "--confirm")).rejects.toThrow();
    expect(await rows("first")).toEqual({ keys: 1, totp: 1, challenges: 1 });
    await run("--uid", "first", "--confirm");
    expect(await rows("first")).toEqual({ keys: 0, totp: 0, challenges: 0 });
  });
});
