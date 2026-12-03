import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/firebase-auth", () => ({ auth: {} }));
vi.mock("@/lib/http", () => ({ http: {} }));
import { creationOptions, requestOptions } from "./passkeys";
describe("native WebAuthn option conversion", () => {
  it("decodes challenges, opaque user handles and credential exclusions without changing verification requirements", () => {
    const options = creationOptions({ challenge: "AAEC", rp: { name: "Example" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }], user: { id: "__4", name: "demo", displayName: "Demo" }, authenticatorSelection: { userVerification: "required", residentKey: "required" }, excludeCredentials: [{ type: "public-key", id: "AQI" }] });
    expect([...new Uint8Array(options.challenge as ArrayBuffer)]).toEqual([0, 1, 2]);
    expect([...new Uint8Array(options.user.id as ArrayBuffer)]).toEqual([255, 254]);
    expect([...new Uint8Array(options.excludeCredentials![0].id as ArrayBuffer)]).toEqual([1, 2]);
    expect(options.authenticatorSelection).toEqual({ userVerification: "required", residentKey: "required" });
    const request = requestOptions({ challenge: "AAEC", userVerification: "required", allowCredentials: [{ type: "public-key", id: "AQI" }] });
    expect(request.userVerification).toBe("required");
    expect([...new Uint8Array(request.allowCredentials![0].id as ArrayBuffer)]).toEqual([1, 2]);
  });
});
