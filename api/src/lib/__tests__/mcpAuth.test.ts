import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  appendOAuthParams,
  hashOpaque,
  isAllowedRedirectUri,
  normalizeScopes,
  normalizeWritePermissions,
  verifyPkceS256,
  withSettingsReadScope,
} from "../mcpAuth.js";

describe("MCP OAuth helpers", () => {
  it("changes only the explicitly selected optional read scope", () => {
    expect(withSettingsReadScope("articles:read recaps:read", true)).toBe("articles:read recaps:read settings:read");
    expect(withSettingsReadScope("articles:read settings:read", true)).toBe("articles:read settings:read");
    expect(withSettingsReadScope("articles:read settings:read", false)).toBe("articles:read");
    expect(withSettingsReadScope("settings:read", false)).toBe("");
  });
  it("accepts Grok loopback and Cursor callbacks but rejects arbitrary redirects", () => {
    expect(isAllowedRedirectUri("http://127.0.0.1:49152/callback")).toBe(true);
    expect(isAllowedRedirectUri("http://localhost:8787/callback")).toBe(true);
    expect(isAllowedRedirectUri("https://www.cursor.com/agents/mcp/oauth/callback")).toBe(true);
    expect(isAllowedRedirectUri("cursor://anysphere.cursor-mcp/oauth/callback")).toBe(true);
    expect(isAllowedRedirectUri("https://attacker.example/callback")).toBe(false);
    expect(isAllowedRedirectUri("http://localhost:8787/not-callback")).toBe(false);
  });

  it.each([
    "https://vscode.dev/redirect",
    "https://insiders.vscode.dev/redirect",
    "http://127.0.0.1/",
    "http://127.0.0.1:33418/",
    "http://localhost:49152/oauth/callback",
    "http://[::1]:65535/oauth/callback",
  ])("accepts client callback %s at registration", uri => {
    expect(isAllowedRedirectUri(uri)).toBe(true);
  });

  it.each([
    "https://vscode.dev/redirect/",
    "https://vscode.dev:443/redirect",
    "https://vscode.dev/redirect?next=/",
    "https://insiders.vscode.dev/redirect#fragment",
    "https://insiders.vscode.dev/other",
    "https://vscode.dev.example.com/redirect",
    "http://vscode.dev/redirect",
    "http://localhost.example.com:33418/",
    "http://192.0.2.1:49152/oauth/callback",
    "http://[::]:49152/oauth/callback",
    "http://user@localhost:49152/oauth/callback",
    "http://localhost:49152/oauth/callback/extra",
    "http://localhost:49152/oauth/callback?extra=1",
    "http://127.0.0.1:65536/",
  ])("rejects unlisted callback %s at registration", uri => {
    expect(isAllowedRedirectUri(uri)).toBe(false);
  });

  it("verifies an RFC 7636 S256 challenge", () => {
    const verifier = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    expect(verifyPkceS256(verifier, challenge)).toBe(true);
    expect(verifyPkceS256(verifier, `${challenge}x`)).toBe(false);
    expect(verifyPkceS256("short", challenge)).toBe(false);
  });

  it("defaults scopes and rejects unknown permissions", () => {
    expect(normalizeScopes("")).toEqual([
      "articles:read", "recaps:read", "stories:read", "transcripts:read",
    ]);
    expect(normalizeScopes("articles:read recaps:read articles:read")).toEqual([
      "articles:read", "recaps:read",
    ]);
    expect(() => normalizeScopes("articles:write")).toThrow("invalid_scope");
    expect(normalizeScopes("settings:read")).toEqual(["settings:read"]);
    expect(normalizeScopes("")).not.toContain("settings:read");
  });

  it("accepts only the closed MCP write-permission categories", () => {
    expect(normalizeWritePermissions(["sources", "library", "sources"])).toEqual(["sources", "library"]);
    expect(normalizeWritePermissions([])).toEqual([]);
    expect(() => normalizeWritePermissions(["api_keys"])).toThrow("Unknown write permission");
    expect(() => normalizeWritePermissions("sources")).toThrow("permissions must be an array");
  });

  it("hashes opaque credentials and preserves redirect state safely", () => {
    expect(hashOpaque("secret")).toMatch(/^[0-9a-f]{64}$/);
    const result = new URL(appendOAuthParams("http://localhost:8787/callback?existing=1", {
      code: "a b", state: "state/value",
    }));
    expect(result.searchParams.get("existing")).toBe("1");
    expect(result.searchParams.get("code")).toBe("a b");
    expect(result.searchParams.get("state")).toBe("state/value");
  });
});
