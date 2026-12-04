import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ verify: vi.fn(), lookup: vi.fn(), write: vi.fn(), log: vi.fn() }));
vi.mock("svix", () => ({ Webhook: class { verify(...args: unknown[]) { return state.verify(...args); } } }));
vi.mock("../../lib/db.js", () => ({
  query: (...args: unknown[]) => state.write(...args),
  queryOne: (...args: unknown[]) => state.lookup(...args),
  queryRows: vi.fn(),
}));
vi.mock("../../lib/secrets.js", () => ({ getSecret: async () => "" }));
vi.mock("../../lib/errorLogger.js", () => ({ logError: (...args: unknown[]) => state.log(...args) }));

import { contentRoutes } from "../content.js";

const mail = {
  from: "newsletter-fixture@example.com", to: ["inbox-fixture@example.com"],
  subject: "synthetic confidential subject", text: "synthetic confidential body",
};
const payload = JSON.stringify({ data: mail });
const receive = () => contentRoutes.request("/newsletter", { method: "POST", body: payload });
const consoleOutput = (mocks: { mock: { calls: unknown[] } }[]) =>
  JSON.stringify(mocks.map(mock => mock.mock.calls));

beforeEach(() => {
  vi.resetAllMocks();
  state.lookup.mockResolvedValueOnce({ id: "feed-fixture", user_id: "owner-fixture", extraction_config: {} });
  state.lookup.mockResolvedValueOnce(null);
  state.lookup.mockResolvedValueOnce({ id: "article-fixture" });
});
afterEach(() => vi.restoreAllMocks());

it("rejects a bad signature before reading the database without logging the exception", async () => {
  const output = vi.spyOn(console, "error").mockImplementation(() => undefined);
  state.verify.mockImplementationOnce(() => { throw new Error(mail.subject); });
  expect((await receive()).status).toBe(401);
  expect(state.lookup).not.toHaveBeenCalled();
  expect(consoleOutput([output])).not.toContain(mail.subject);
});

it("keeps verified ingestion and stored content without logging mail details", async () => {
  const output = ["log", "warn", "error"].map(name =>
    vi.spyOn(console, name as "log" | "warn" | "error").mockImplementation(() => undefined));
  expect((await receive()).status).toBe(200);
  expect(state.verify).toHaveBeenCalledWith(payload, expect.any(Object));
  expect(state.write).toHaveBeenCalledWith(expect.stringContaining("newsletter_raw_emails"),
    expect.arrayContaining([mail.from, mail.subject, mail.text]));
  for (const privateValue of [mail.from, mail.to[0], mail.subject, mail.text]) {
    expect(consoleOutput(output)).not.toContain(privateValue);
  }
});

it("records only the processing stage when a store error contains sensitive values", async () => {
  const output = ["log", "warn", "error"].map(name =>
    vi.spyOn(console, name as "log" | "warn" | "error").mockImplementation(() => undefined));
  state.lookup.mockReset().mockRejectedValueOnce(new Error(mail.subject));
  const response = await receive();
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain(mail.subject);
  expect(state.log).toHaveBeenCalledWith({
    functionName: "process-newsletter",
    message: "Newsletter processing failed",
    details: { stage: "resolve-source" },
  });
  expect(consoleOutput(output)).not.toContain(mail.subject);
});
