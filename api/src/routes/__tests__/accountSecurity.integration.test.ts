import type { SecurityClaims } from "../../lib/accountSecurity.js";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
const state = vi.hoisted(() => ({ pool: null as Pool | null, users: new Map<string, { uid: string; emailVerified: boolean; disabled: boolean; multiFactor: { enrolledFactors: { uid: string; factorId: string }[] } }>(), decoded: {} as SecurityClaims & { uid?: string; email?: string; email_verified?: boolean }, mint: vi.fn(), verifyToken: vi.fn(),
  barrier: false, waiters: [] as (() => void)[] }));
vi.mock("../../lib/db.js", () => ({ getPool: () => state.pool,
  query: (sql: string, args: unknown[]) => state.pool.query(sql, args),
  queryOne: async (sql: string, args: unknown[]) => {
    const row = (await state.pool.query(sql, args)).rows[0] || null;
    // Force both requests past the original password-only policy snapshot.
    // The mutation must independently recheck that snapshot under its lock.
    if (state.barrier && sql.includes("AS passkey_active")) await new Promise<void>((resolve) => {
      state.waiters.push(resolve);
      if (state.waiters.length === 2) { state.barrier = false; for (const ready of state.waiters.splice(0)) ready(); }
    });
    return row;
  },
  queryRows: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows }));
vi.mock("../../lib/firebase.js", () => ({ getAuth: () => ({
  verifyIdToken: state.verifyToken, getUser: vi.fn(async (uid: string) => state.users.get(uid)),
  createCustomToken: state.mint,
}) }));
import { accountSecurityRoutes } from "../accountSecurity.js";
import { securityEvidence, securitySessionAllowed, webauthnUserHandle } from "../../lib/accountSecurity.js";

const dbUrl = process.env.MCP_TEST_DATABASE_URL;
let fixtureTime = Date.now();
const origin = "https://app.goodbrief.co", rpID = "app.goodbrief.co";
const post = (path: string, body = {}, user = true, requestOrigin = origin) => accountSecurityRoutes.request(path, {
  method: "POST", headers: { "Content-Type": "application/json", Origin: requestOrigin, ...(user ? { Authorization: "Bearer fixture-user" } : {}) }, body: JSON.stringify(body),
});
// Small CBOR fixture encoder only, never shipped as application verification.
function cbor(value: unknown): Buffer {
  const prefix = (major: number, length: number) => length < 24 ? Buffer.from([major * 32 + length]) : length < 256 ? Buffer.from([major * 32 + 24, length]) : Buffer.from([major * 32 + 25, length >> 8, length & 255]);
  if (typeof value === "number") return value < 0 ? prefix(1, -1 - value) : prefix(0, value);
  if (Buffer.isBuffer(value)) return Buffer.concat([prefix(2, value.length), value]);
  if (typeof value === "string") return Buffer.concat([prefix(3, Buffer.byteLength(value)), Buffer.from(value)]);
  const entries = value instanceof Map ? [...value] : Object.entries(value);
  return Buffer.concat([prefix(5, entries.length), ...entries.flatMap(([key, item]) => [cbor(key), cbor(item)])]);
}
function authenticator(registeredOrigin = origin, registeredRp = rpID) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const cose = cbor(new Map<number, number | Buffer>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]));
  const id = randomBytes(32).toString("base64url");
  const data = (challenge: string, type: string, custom: Record<string, unknown> = {}) => Buffer.from(JSON.stringify({ type, challenge, origin: registeredOrigin, crossOrigin: false, ...custom }));
  const authData = (flags: number, counter: number, rp = registeredRp) => {
    const count = Buffer.alloc(4); count.writeUInt32BE(counter);
    return Buffer.concat([createHash("sha256").update(rp).digest(), Buffer.from([flags]), count]);
  };
  return { id, cose, register(challenge: string, custom: Record<string, unknown> = {}, flags = 0x45) {
    const length = Buffer.from([0, 32]);
    const attestation = cbor({ fmt: "none", attStmt: {}, authData: Buffer.concat([authData(flags, 0), Buffer.alloc(16), length, Buffer.from(id, "base64url"), cose]) });
    return { id, rawId: id, type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: data(challenge, "webauthn.create", custom).toString("base64url"), attestationObject: attestation.toString("base64url"), transports: ["internal"] } };
  }, assert(challenge: string, counter: number, custom: Record<string, unknown> = {}, flags = 5, rp = registeredRp, userId = "alice") {
    const clientData = data(challenge, "webauthn.get", custom), ad = authData(flags, counter, rp);
    return { id, rawId: id, type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: clientData.toString("base64url"), authenticatorData: ad.toString("base64url"), userHandle: webauthnUserHandle(userId).toString("base64url"), signature: sign("sha256", Buffer.concat([ad, createHash("sha256").update(clientData).digest()]), privateKey).toString("base64url") } };
  } };
}

describe.skipIf(!dbUrl)("passkeys with real signatures and PostgreSQL", () => {
  useBaselineDatabase(dbUrl, db => { state.pool = db; });
  beforeAll(async () => {
    vi.spyOn(Date, "now").mockImplementation(() => fixtureTime);
  });
  afterAll(() => vi.restoreAllMocks());
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(async () => {
    state.barrier = false; state.waiters = [];
    fixtureTime += 60_001; // separate availability-limit windows, not authorization
    await state.pool.query("TRUNCATE profiles CASCADE; INSERT INTO profiles(user_id,approved) VALUES ('alice', true), ('bob', true), ('pending', false)");
    state.decoded = { uid: "alice", email: "alice@example.test", email_verified: true, auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: "password" } };
    state.users.set("alice", { uid: "alice", emailVerified: true, disabled: false, multiFactor: { enrolledFactors: [] } });
    state.verifyToken.mockReset().mockImplementation(async () => state.decoded);
    state.mint.mockReset().mockResolvedValue("synthetic-custom-token");
  });
  const enroll = async (device: ReturnType<typeof authenticator>, reader = origin) => {
    const options = await (await post("/passkeys/register/options", {}, true, reader)).json();
    const response = await post("/passkeys/register/verify", { id: options.id, name: "Fixture passkey", credential: device.register(options.options.challenge) }, true, reader);
    expect(response.status).toBe(200);
    return (await state.pool.query("SELECT * FROM auth_passkeys")).rows[0];
  };
  const loginOptions = async () => await (await post("/passkeys/authenticate/options", {}, false)).json();
  it("registers a UV credential, blocks password-only sessions, and verifies signed passkey login", async () => {
    const device = authenticator(), key = await enroll(device);
    expect(await securitySessionAllowed("alice", { provider: "password" })).toBe(false);
    const options = await loginOptions();
    const result = await post("/passkeys/authenticate/verify", { id: options.id, credential: device.assert(options.options.challenge, 1) }, false);
    expect(result.status).toBe(200);
    expect(state.mint).toHaveBeenLastCalledWith("alice", expect.objectContaining({ goodbrief_passkey: key.id }));
    expect(result.headers.get("Cache-Control")).toContain("no-store");
    expect(Number((await state.pool.query("SELECT counter FROM auth_passkeys")).rows[0].counter)).toBe(1);
  });
  it("verifies a stored passkey from an explicit reader alias with its original RP ID", async () => {
    const rp = "reader.example.com";
    const first = "https://" + rp;
    const alias = "https://new.reader.example.com";
    vi.stubEnv("APP_ORIGIN", first);
    const device = authenticator(first, rp);
    await enroll(device, first);

    vi.stubEnv("APP_ORIGIN", alias);
    vi.stubEnv("ADDITIONAL_READER_ORIGINS", first);
    vi.stubEnv("WEBAUTHN_RP_ID", rp);
    expect((await post("/passkeys/authenticate/options", {}, false, origin)).status).toBe(403);
    const options = await (await post("/passkeys/authenticate/options", {}, false, alias)).json();
    expect(options.options.rpId).toBe(rp);
    const credential = device.assert(options.options.challenge, 1, { origin: alias });
    expect((await post("/passkeys/authenticate/verify", { id: options.id, credential }, false, alias)).status).toBe(200);
  });
  it("does not activate passkey protection when token signing is unavailable", async () => {
    const device = authenticator();
    const options = await (await post("/passkeys/register/options")).json();
    state.mint.mockRejectedValueOnce(new Error("fixture signer unavailable"));
    const response = await post("/passkeys/register/verify", { id: options.id, name: "Not activated", credential: device.register(options.options.challenge) });
    expect(response.status).toBe(503);
    expect((await state.pool.query("SELECT count(*)::int AS count FROM auth_passkeys")).rows[0].count).toBe(0);
    expect(await securitySessionAllowed("alice", { provider: "password" })).toBe(true);
  });
  it("atomically burns challenges and rejects replay, expiry and concurrent redemption", async () => {
    const device = authenticator(); await enroll(device);
    const options = await loginOptions(), request = { id: options.id, credential: device.assert(options.options.challenge, 1) };
    const results = await Promise.all([post("/passkeys/authenticate/verify", request, false), post("/passkeys/authenticate/verify", request, false)]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 400]);
    const expired = await loginOptions();
    await state.pool.query("UPDATE auth_security_challenges SET expires_at = now() - interval '1 second'");
    expect((await post("/passkeys/authenticate/verify", { id: expired.id, credential: device.assert(expired.options.challenge, 2) }, false)).status).toBe(400);
  });
  it("does not let concurrent password-only enrollments sneak a second key past the first factor", async () => {
    const a = authenticator(), b = authenticator();
    const first = await (await post("/passkeys/register/options")).json();
    const second = await (await post("/passkeys/register/options")).json();
    state.barrier = true;
    const results = await Promise.all([
      post("/passkeys/register/verify", { id: first.id, name: "Owner", credential: a.register(first.options.challenge) }),
      post("/passkeys/register/verify", { id: second.id, name: "Concurrent password holder", credential: b.register(second.options.challenge) }),
    ]);
    expect(results.map(result => result.status).sort()).toEqual([200, 403]);
    expect(await results.find(result => result.status === 403)!.json()).toMatchObject({ code: "MFA_REQUIRED" });
    expect((await state.pool.query("SELECT count(*)::int AS count FROM auth_passkeys")).rows[0].count).toBe(1);
  });
  it("rejects a session revoked between the route check and the locked enrollment", async () => {
    state.verifyToken.mockResolvedValueOnce(state.decoded).mockRejectedValueOnce(new Error("Revoked"));
    expect((await post("/totp/enrollment/start")).status).toBe(401);
    expect(state.verifyToken).toHaveBeenCalledTimes(2);
    expect(state.verifyToken.mock.calls.every(([, checkRevoked]) => checkRevoked === true)).toBe(true);
    expect((await state.pool.query("SELECT id FROM auth_security_challenges")).rowCount).toBe(0);
  });
  it("invalidates outstanding TOTP enrollment tickets when another factor is added", async () => {
    const ticket = await (await post("/totp/enrollment/start")).json();
    await enroll(authenticator());
    state.users.get("alice").multiFactor.enrolledFactors = [{ uid: "late-factor", factorId: "totp" }];
    expect((await post("/totp/enrollment/finish", { id: ticket.id, factor_uid: "late-factor" })).status).toBe(400);
    expect((await state.pool.query("SELECT count(*)::int AS count FROM auth_totp_factors")).rows[0].count).toBe(0);
  });
  it.each(["origin", "challenge", "rp", "uv", "signature", "userHandle", "crossOrigin", "counter"])("rejects a bad %s without minting a token", async (kind) => {
    const device = authenticator(); await enroll(device); state.mint.mockClear();
    if (kind === "counter") await state.pool.query("UPDATE auth_passkeys SET counter = 5");
    const options = await loginOptions();
    const credential = device.assert(kind === "challenge" ? "wrong" : options.options.challenge, 1,
      kind === "origin" ? { origin: "https://attacker.test" } : kind === "crossOrigin" ? { crossOrigin: true } : {},
      kind === "uv" ? 1 : 5, kind === "rp" ? "attacker.test" : rpID, kind === "userHandle" ? "bob" : "alice");
    if (kind === "signature") credential.response.signature = randomBytes(64).toString("base64url");
    expect((await post("/passkeys/authenticate/verify", { id: options.id, credential }, false)).status).toBe(400);
    expect(state.mint).not.toHaveBeenCalled();
  });
  it("binds reauthentication and registration to the authenticated account", async () => {
    const device = authenticator(), key = await enroll(device);
    state.decoded = { ...state.decoded, uid: "bob" };
    const options = await (await post("/passkeys/reauthenticate/options")).json();
    expect((await post("/passkeys/authenticate/verify", { id: options.id, credential: device.assert(options.options.challenge, 1) }, false)).status).toBe(400);
    const register = await (await post("/passkeys/register/options")).json();
    state.decoded = { ...state.decoded, uid: "alice", firebase: { sign_in_provider: "custom" }, goodbrief_passkey: key.id, goodbrief_passkey_at: Math.floor(Date.now() / 1000) };
    expect((await post("/passkeys/register/verify", { id: register.id, name: "Attacker key", credential: authenticator().register(register.options.challenge) })).status).toBe(400);
  });
  it.each(["disabled", "unverified", "unapproved"])("refuses passkey login for %s accounts", async (kind) => {
    const device = authenticator(); await enroll(device); state.mint.mockClear();
    if (kind === "disabled") state.users.get("alice").disabled = true;
    if (kind === "unverified") state.users.get("alice").emailVerified = false;
    if (kind === "unapproved") await state.pool.query("UPDATE profiles SET approved = false");
    const options = await loginOptions();
    expect((await post("/passkeys/authenticate/verify", { id: options.id, credential: device.assert(options.options.challenge, 1) }, false)).status).toBe(400);
    expect(state.mint).not.toHaveBeenCalled();
  });
  it("does not let a password thief trust their own native Firebase TOTP factor", async () => {
    const device = authenticator(); await enroll(device);
    state.users.get("alice").multiFactor.enrolledFactors = [{ uid: "rogue", factorId: "totp" }];
    state.decoded.firebase = { sign_in_provider: "password", sign_in_second_factor: "totp", second_factor_identifier: "rogue" };
    expect((await post("/totp/enrollment/start")).status).toBe(403);
    expect(await securitySessionAllowed("alice", securityEvidence(state.decoded))).toBe(false);
  });
  it("trusts only a new native TOTP factor using a single-use preauthorized ticket", async () => {
    const ticket = await (await post("/totp/enrollment/start")).json();
    state.users.get("alice").multiFactor.enrolledFactors = [{ uid: "new-totp", factorId: "totp" }];
    const request = { id: ticket.id, factor_uid: "new-totp" };
    expect((await post("/totp/enrollment/finish", request)).status).toBe(200);
    expect((await post("/totp/enrollment/finish", request)).status).toBe(400);
    expect(await securitySessionAllowed("alice", { provider: "password" })).toBe(false);
    expect(await securitySessionAllowed("alice", { provider: "password", totpUid: "new-totp" })).toBe(true);
  });
  it("burns a failed native enrollment ticket rather than allowing it to be reused", async () => {
    const ticket = await (await post("/totp/enrollment/start")).json();
    expect((await post("/totp/enrollment/finish", { id: ticket.id, factor_uid: "missing" })).status).toBe(400);
    state.users.get("alice").multiFactor.enrolledFactors = [{ uid: "missing", factorId: "totp" }];
    expect((await post("/totp/enrollment/finish", { id: ticket.id, factor_uid: "missing" })).status).toBe(400);
  });
  it("rejects unverified registration and untrusted registration origins", async () => {
    for (const scenario of ["uv", "origin"]) {
      const options = await (await post("/passkeys/register/options")).json();
      const device = authenticator();
      const response = await post("/passkeys/register/verify", { id: options.id, name: "Bad registration",
        credential: device.register(options.options.challenge, scenario === "origin" ? { origin: "https://attacker.test" } : {}, scenario === "uv" ? 0x41 : 0x45) });
      expect(response.status).toBe(400);
    }
    expect((await state.pool.query("SELECT count(*)::int AS count FROM auth_passkeys")).rows[0].count).toBe(0);
  });
  it("requires fresh proof for removal, scopes it to the owner, and revokes removed-key sessions immediately", async () => {
    const key = await enroll(authenticator());
    const remove = () => post(`/passkeys/${key.id}/remove`, { confirm: true });
    const remaining = () => state.pool.query("SELECT id FROM auth_passkeys WHERE id=$1", [key.id]);
    const denied = await remove();
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: "MFA_REQUIRED" });
    expect((await remaining()).rowCount).toBe(1);

    // A fresh session independently allowed for another account reaches the ownership predicate.
    state.decoded.uid = "bob";
    expect((await remove()).status).toBe(400);
    expect((await remaining()).rowCount).toBe(1);
    state.decoded.uid = "alice";
    state.decoded = { ...state.decoded, firebase: { sign_in_provider: "custom" }, goodbrief_passkey: key.id, goodbrief_passkey_at: Math.floor(Date.now() / 1000) };
    state.decoded.auth_time -= 301;
    expect((await remove()).status).toBe(401);
    expect((await post("/passkeys/register/options")).status).toBe(401);
    expect((await post("/totp/enrollment/start")).status).toBe(401);
    expect((await remaining()).rowCount).toBe(1);
    state.decoded.auth_time += 301;
    state.decoded.goodbrief_passkey_at = state.decoded.auth_time - 301;
    expect((await remove()).status).toBe(401);
    state.decoded.goodbrief_passkey_at = state.decoded.auth_time;
    state.decoded.uid = "bob";
    expect((await remove()).status).toBe(403);
    state.decoded.uid = "alice";
    expect((await remove()).status).toBe(200);
    expect((await remaining()).rowCount).toBe(0);
    expect(await securitySessionAllowed("alice", securityEvidence(state.decoded))).toBe(false);
    expect(await securitySessionAllowed("alice", { provider: "password" })).toBe(true);
  });
  it("rejects unknown HTTP origins and unauthenticated enrollment", async () => {
    expect((await post("/passkeys/authenticate/options", {}, false, "https://attacker.test")).status).toBe(403);
    expect((await post("/passkeys/register/options", {}, false)).status).toBe(401);
    expect(state.mint).not.toHaveBeenCalled();
  });
});
