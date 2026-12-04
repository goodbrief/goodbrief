import { afterEach, expect, it, vi } from "vitest";
import { corsOrigin } from "../corsPolicy.js";
import { imageApiOrigin, publicApiOrigin, publicAppOrigin, webauthnConfig } from "../publicOrigins.js";

afterEach(() => vi.unstubAllEnvs());

it.each(["development", "test"])("uses localhost and the API listener port in %s", mode => {
  vi.stubEnv("NODE_ENV", mode);
  vi.stubEnv("API_BASE_URL", undefined);
  vi.stubEnv("APP_ORIGIN", undefined);
  vi.stubEnv("PORT", undefined);
  expect(publicApiOrigin()).toBe("http://localhost:8080");
  expect(publicAppOrigin()).toBe("http://localhost:8080");
  vi.stubEnv("PORT", "8081");
  expect(publicApiOrigin()).toBe("http://localhost:8081");
});

it("requires an explicit API origin in production", () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("API_BASE_URL", undefined);
  expect(publicApiOrigin).toThrow("API_BASE_URL");
});

it.each(["http://localhost", "invalid", "https://api.example.com/path", "https://api.example.com/?query",
  "https://api.example.com/#fragment", "https://user@api.example.com"])("rejects invalid production origins (%s)", value => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("API_BASE_URL", value);
  vi.stubEnv("APP_ORIGIN", value);
  expect(publicApiOrigin).toThrow("API_BASE_URL");
  expect(publicAppOrigin).toThrow("APP_ORIGIN");
});

const previousReader = "https://app.goodbrief.co";
const localReaders = ["http://localhost:5173", "http://localhost:8080"];

it("preserves the production and local CORS decision matrix and passkey binding", () => {
  vi.stubEnv("APP_ORIGIN", undefined);
  vi.stubEnv("ADDITIONAL_READER_ORIGINS", undefined);
  vi.stubEnv("WEBAUTHN_RP_ID", undefined);
  vi.stubEnv("FIREBASE_AUTH_EMULATOR_HOST", undefined);
  for (const mode of ["production", "development"]) {
    vi.stubEnv("NODE_ENV", mode);
    expect(corsOrigin(previousReader)).toBe(previousReader);
    for (const origin of localReaders) expect(corsOrigin(origin)).toBe(mode === "production" ? null : origin);
    for (const origin of ["null", "", previousReader + "/", previousReader + ".example.com", "http://localhost:5174"]) {
      expect(corsOrigin(origin)).toBeNull();
    }
    expect(webauthnConfig()).toEqual({ rpID: "app.goodbrief.co", origins: [previousReader] });
  }
  vi.stubEnv("FIREBASE_AUTH_EMULATOR_HOST", "localhost:9099");
  expect(webauthnConfig()).toEqual({ rpID: "localhost", origins: localReaders });
  vi.stubEnv("NODE_ENV", "production");
  expect(webauthnConfig()).toEqual({ rpID: "app.goodbrief.co", origins: [previousReader] });
});

it("allows only explicit reader origins and binds passkeys to the configured RP", () => {
  const reader = "https://reader.example.com";
  const alias = "https://alias.reader.example.com:8443";
  const unrelated = "https://other.example.net";
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APP_ORIGIN", reader + "/");
  vi.stubEnv("API_BASE_URL", "https://api.example.net");
  vi.stubEnv("ADDITIONAL_READER_ORIGINS", alias + ", " + unrelated);
  expect(publicAppOrigin()).toBe(reader);
  expect(publicApiOrigin()).toBe("https://api.example.net");
  for (const origin of [reader, alias, unrelated]) expect(corsOrigin(origin)).toBe(origin);
  for (const origin of [previousReader, "https://api.example.net", reader + ".example.net", alias + "/", ...localReaders]) {
    expect(corsOrigin(origin)).toBeNull();
  }
  expect(webauthnConfig()).toEqual({ rpID: "reader.example.com", origins: [reader, alias] });
  vi.stubEnv("APP_ORIGIN", alias);
  vi.stubEnv("ADDITIONAL_READER_ORIGINS", reader);
  vi.stubEnv("WEBAUTHN_RP_ID", "reader.example.com");
  expect(webauthnConfig()).toEqual({ rpID: "reader.example.com", origins: [alias, reader] });
});

it("treats empty optional origin settings as unset", () => {
  vi.stubEnv("NODE_ENV", "production");
  for (const name of ["APP_ORIGIN", "ADDITIONAL_READER_ORIGINS", "WEBAUTHN_RP_ID", "PUBLIC_API_BASE", "API_BASE_URL"]) {
    vi.stubEnv(name, "");
  }
  expect(webauthnConfig()).toEqual({ rpID: "app.goodbrief.co", origins: [previousReader] });
  expect(publicAppOrigin()).toBe(previousReader);
  expect(imageApiOrigin()).toBe("https://api-app.goodbrief.co");
  expect(publicApiOrigin).toThrow(/API_BASE_URL: expected/);
});

it.each(["https://*.example.com", "https://reader.example.com,", " ", "https://reader.example.com/a/.."])(
  "rejects the entire reader allowlist if an entry is invalid (%s)", value => {
    vi.stubEnv("ADDITIONAL_READER_ORIGINS", value);
    expect(() => corsOrigin(previousReader)).toThrow(/ADDITIONAL_READER_ORIGINS: expected an HTTPS origin/);
  });

it.each(["https://reader.example.com", "reader.example.com:443", "example.net", "*.example.com"])(
  "rejects an invalid or unrelated WebAuthn RP ID (%s)", value => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_ORIGIN", "https://reader.example.com");
    vi.stubEnv("WEBAUTHN_RP_ID", value);
    expect(webauthnConfig).toThrow(/WEBAUTHN_RP_ID: expected an exact reader hostname/);
  });

it("rejects a malformed explicit image origin even with a valid API base", () => {
  vi.stubEnv("PUBLIC_API_BASE", "https://images.example.net/path");
  expect(imageApiOrigin).toThrow(/PUBLIC_API_BASE: expected an HTTPS origin/);
});
