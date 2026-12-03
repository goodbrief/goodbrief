import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../db.js", () => ({ queryOne: (...args: unknown[]) => state.query(...args) }));
import { isRecentSecurityLogin, securityEvidence, securitySessionAllowed, webauthnUserHandle } from "../accountSecurity.js";

beforeEach(() => vi.clearAllMocks());
describe("account MFA policy", () => {
  it("rejects a password-only or untrusted native TOTP session when protection is enabled", async () => {
    state.query.mockResolvedValue({ required: true, passkey_active: false, totp_active: false });
    expect(await securitySessionAllowed("alice", { provider: "password" })).toBe(false);
    expect(await securitySessionAllowed("alice", { provider: "password", totpUid: "attacker-enrolled-in-firebase" })).toBe(false);
  });
  it("allows only an active passkey attested by a Firebase custom session", async () => {
    state.query.mockResolvedValue({ required: true, passkey_active: true, totp_active: false });
    const proof = { provider: "custom", passkeyId: "key", passkeyAt: Math.floor(Date.now() / 1000) };
    expect(await securitySessionAllowed("alice", proof)).toBe(true);
    expect(await securitySessionAllowed("alice", { ...proof, provider: "password" })).toBe(false);
    expect(await securitySessionAllowed("alice", { ...proof, passkeyAt: undefined })).toBe(false);
    expect(await securitySessionAllowed("alice", { ...proof, passkeyAt: proof.passkeyAt + 100 })).toBe(false);
    state.query.mockResolvedValue({ required: false, passkey_active: false, totp_active: false });
    expect(await securitySessionAllowed("alice", proof)).toBe(false); // removed last key
  });
  it("accepts a trusted native TOTP UID and never trusts arbitrary token fields", async () => {
    const decoded = { firebase: { sign_in_provider: "password", sign_in_second_factor: "totp", second_factor_identifier: "known" } };
    state.query.mockResolvedValue({ required: true, passkey_active: false, totp_active: true });
    expect(await securitySessionAllowed("alice", securityEvidence(decoded))).toBe(true);
    expect(securityEvidence({ ...decoded, firebase: { sign_in_second_factor: "phone", second_factor_identifier: "known" } }).totpUid).toBeUndefined();
    expect(state.query.mock.calls[0][1]).toEqual(["alice", "", "known"]);
    // Native reauthentication may retain additional claims from a preceding
    // custom session. Fresh trusted native proof must remain usable.
    expect(await securitySessionAllowed("alice", { ...securityEvidence(decoded), passkeyId: "old-key", passkeyAt: 1 })).toBe(true);
    expect(isRecentSecurityLogin({ ...decoded, auth_time: 1000, goodbrief_passkey: "old-key", goodbrief_passkey_at: 1 }, 1000)).toBe(true);
  });
  it("fails closed on missing database state", async () => {
    state.query.mockResolvedValue(null);
    await expect(securitySessionAllowed("alice", {})).rejects.toThrow("unavailable");
  });
  it("does not let custom-token re-exchange refresh a stale passkey ceremony", () => {
    expect(isRecentSecurityLogin({ auth_time: 1000, goodbrief_passkey: "key", goodbrief_passkey_at: 100 }, 1000)).toBe(false);
    expect(isRecentSecurityLogin({ auth_time: 1000, goodbrief_passkey: "key", goodbrief_passkey_at: 999 }, 1000)).toBe(true);
    expect(isRecentSecurityLogin({ auth_time: 1100 }, 1000)).toBe(false);
    expect(isRecentSecurityLogin({ auth_time: 0 }, 1000)).toBe(false);
  });
  it("uses stable opaque 32-byte handles with no email or raw UID", () => {
    expect(webauthnUserHandle("alice")).toEqual(webauthnUserHandle("alice"));
    expect(webauthnUserHandle("alice")).not.toEqual(webauthnUserHandle("bob"));
    expect(webauthnUserHandle("alice").length).toBe(32);
  });
});
