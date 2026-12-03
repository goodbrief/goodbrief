import { afterEach, expect, it, vi } from "vitest";
import { publicApiOrigin, publicAppOrigin } from "../publicOrigins.js";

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
