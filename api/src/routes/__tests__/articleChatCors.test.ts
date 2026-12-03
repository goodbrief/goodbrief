import type { Context, Next } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { app } from "../../app.js";

vi.mock(import("../../middleware/auth.js"), async (original) => ({
  ...await original(),
  requireAuth: async (c: Context, next: Next) => {
    c.set("userId", "test-user");
    await next();
  },
}));
vi.mock("../../lib/db.js", () => ({ queryOne: async () => ({ title: "Test article" }) }));
vi.mock("../../lib/gemini.js", () => ({ getModelPref: async () => "test-model" }));
vi.mock("../../lib/llm.js", () => ({ callLLMStream: async function* () { yield "Test reply"; } }));

afterEach(() => vi.unstubAllEnvs());

it.each([
  ["production", "http://localhost:5173", null],
  ["production", "https://app.goodbrief.co", "https://app.goodbrief.co"],
  ["development", "http://localhost:8080", "http://localhost:8080"],
])("applies the shared CORS policy to article chat in %s for %s", async (env, origin, expected) => {
  vi.stubEnv("NODE_ENV", env);
  vi.stubEnv("EDGE_GATE", "monitor");
  const response = await app.request("/api/articles/chat", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ articleId: "test-article", messages: [{ role: "user", content: "Test" }] }),
  });
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("Test reply");
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe(expected);
});
