import { c0Controls } from "./controlCharacters.js";
import { createHash, randomBytes } from "node:crypto";
import { publicApiOrigin } from "./publicOrigins.js";
const displayNameControls = new RegExp(String.raw`[${c0Controls}\u007f]`, "g");


export function mcpResourceUrl(): string {
  return `${publicApiOrigin()}/mcp`;
}

export const MCP_SCOPES = [
  "articles:read",
  "recaps:read",
  "stories:read",
  "transcripts:read",
  "settings:read",
] as const;

// New sensitive read categories require explicit consent; do not widen default grants.
export const MCP_DEFAULT_SCOPES = MCP_SCOPES.filter(scope => scope !== "settings:read");

export type McpScope = (typeof MCP_SCOPES)[number];

/** Only first-party, authenticated user consent may change this optional read
 * scope. Editing rights and OAuth token/refresh parameters never imply it. */
export function withSettingsReadScope(scope: string, enabled: boolean): string {
  const scopes = scope.split(/\s+/).filter(Boolean).filter(item => item !== "settings:read");
  if (enabled) scopes.push("settings:read");
  return [...new Set(scopes)].join(" ");
}

/** GoodBrief-managed, per-connection capabilities. These are deliberately not
 * OAuth defaults: read-only unless the user explicitly enables categories
 * on the consent screen or later in Settings. */
export const MCP_WRITE_PERMISSIONS = [
  "sources",
  "library",
  "stories",
  "ai_actions",
  "delivery",
  "settings",
  "destructive",
] as const;

export type McpWritePermission = (typeof MCP_WRITE_PERMISSIONS)[number];

export function normalizeWritePermissions(value: unknown): McpWritePermission[] {
  if (!Array.isArray(value)) throw new Error("permissions must be an array");
  if (value.some((entry) => typeof entry !== "string")) throw new Error("Unknown write permission");
  const unique = [...new Set(value as string[])];
  if (unique.some((entry) => !MCP_WRITE_PERMISSIONS.includes(entry as McpWritePermission))) {
    throw new Error("Unknown write permission");
  }
  return unique as McpWritePermission[];
}

const TRUSTED_HTTPS_REDIRECT_HOSTS = new Set([
  "www.cursor.com",
  "cursor.com",
  "claude.ai",
  "www.claude.ai",
  "chatgpt.com",
]);

const EXACT_REDIRECT_URIS = new Set([
  "cursor://anysphere.cursor-mcp/oauth/callback",
  "https://vscode.dev/redirect",
  "https://insiders.vscode.dev/redirect",
]);

// Keep the literal host and everything after the port for RFC 8252 comparison.
const LOOPBACK_URI = /^http:\/\/(?<host>127\.0\.0\.1|\[::1\]|localhost)(?::\d+)?(?<suffix>\/[^#\s]*)$/;

export function randomOpaque(prefix: string, bytes = 32): string {
  return `${prefix}${randomBytes(bytes).toString("base64url")}`;
}
export function hashOpaque(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const actual = createHash("sha256").update(verifier).digest("base64url");
  return actual === challenge;
}

export function normalizeScopes(value: unknown): string[] {
  const requested = String(value || "").split(/\s+/).filter(Boolean);
  const scopes = requested.length ? requested : [...MCP_DEFAULT_SCOPES];
  const unique = [...new Set(scopes)];
  if (unique.some((scope) => !MCP_SCOPES.includes(scope as McpScope))) {
    throw new Error("invalid_scope");
  }
  return unique;
}

export function isAllowedRedirectUri(value: string): boolean {
  if (EXACT_REDIRECT_URIS.has(value)) return true;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (url.username || url.password || url.hash) return false;
  if (url.protocol === "http:") {
    const suffix = LOOPBACK_URI.exec(value)?.groups?.suffix;
    if (suffix === "/" || suffix === "/oauth/callback") return true;
    return (
      (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]") &&
      url.pathname === "/callback"
    );
  }
  return url.protocol === "https:" && TRUSTED_HTTPS_REDIRECT_HOSTS.has(url.hostname);
}

export function matchesRegisteredRedirectUri(requested: string, registered: string[]): boolean {
  if (registered.includes(requested)) return true;
  const loopback = LOOPBACK_URI.exec(requested)?.groups;
  if (!loopback || !URL.canParse(requested)) return false;
  return registered.some(uri => {
    const candidate = LOOPBACK_URI.exec(uri)?.groups;
    return candidate?.host === loopback.host && candidate.suffix === loopback.suffix;
  });
}

export function appendOAuthParams(redirectUri: string, params: Record<string, string>): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  url.searchParams.set("iss", publicApiOrigin());
  return url.toString();
}

export function clientDisplayName(value: unknown): string {
  const clean = String(value || "MCP client").replace(displayNameControls, " ").trim();
  return clean.slice(0, 120) || "MCP client";
}
