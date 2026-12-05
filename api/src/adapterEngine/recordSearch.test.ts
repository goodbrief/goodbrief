import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { recordSearchRoutes } from "./routes.js";
import { id } from "./testing/recordStore.js";

function setup() {
  const read = vi.fn(async () => []);
  const app = new Hono();
  app.route("/api/adapter-records", recordSearchRoutes(read, async (c, next) => {
    c.set("userId", "fixture-owner");
    c.set("isCron", false);
    await next();
  }));
  // Capture the same exception the application's central error logger would receive.
  const errors: string[] = [];
  app.onError((err, c) => { errors.push(err.message); return c.json({ error: "Internal server error" }, 500); });
  return { read, errors, get: (params: URLSearchParams) => app.request("/api/adapter-records/search?" + params) };
}

it("rejects invalid database text in a JSON filter before storage sees it", async () => {
  const { read, get } = setup();
  for (const value of ["\u0000", "\ud800", "\udc00"]) {
    const filters = JSON.stringify([{ field: "city", op: "contains", value }]);
    expect((await get(new URLSearchParams({ binding_id: id(1), filters }))).status).toBe(400);
  }
  expect(read).not.toHaveBeenCalled();
});

it("keeps driver diagnostics out of the application error log", async () => {
  const { read, errors, get } = setup();
  read.mockRejectedValue(new Error("synthetic row detail"));
  expect((await get(new URLSearchParams({ q: "title" }))).status).toBe(500);
  expect(errors).toEqual(["Adapter record service unavailable"]);
});

it("requires scoped, bounded, closed filter operands", async () => {
  const { get, read } = setup();
  const good = { field: "area", op: "gte", value: 3 };
  for (const filters of ["{", "null", JSON.stringify(Array(9).fill(good)), JSON.stringify([{ ...good, op: "like" }]),
    JSON.stringify([{ ...good, value: {} }]), JSON.stringify([{ ...good, field: "x)" }])]) {
    expect((await get(new URLSearchParams({ binding_id: id(1), filters }))).status).toBe(400);
  }
  expect((await get(new URLSearchParams({ filters: JSON.stringify([good]) }))).status).toBe(400);
  expect(read).not.toHaveBeenCalled();
});
