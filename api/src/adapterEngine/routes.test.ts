import { Hono, type MiddlewareHandler } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAdapterRecordRoutes, mountAdapterRecordRoutes } from "./routes.js";
import { id, MemoryRecordStore, other, owner, record } from "./testing/recordStore.js";

const path = "/api/adapter-records";
const body = { feed_id: id(1), binding_id: id(11), request_id: id(30) };
const post = (input: unknown) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });

function setup(user = owner, store = new MemoryRecordStore()) {
  const requireAuth: MiddlewareHandler = async (c, next) => {
    if (user === "anonymous") return c.json({ error: "Unauthorized" }, 401);
    c.set("userId", user);
    c.set("isCron", user === "cron");
    await next();
  };
  const app = new Hono();
  mountAdapterRecordRoutes(app, { store, requireAuth, gate: true });
  return { app, store, requireAuth, get: (query: string) => app.request(path + query) };
}

afterEach(() => vi.unstubAllEnvs());

describe("adapter record routes", () => {
  it("leaves the router and mount empty by default and when explicitly disabled", () => {
    const { store, requireAuth } = setup();
    // The environment alone never enables the routes; only an explicit resolved gate does.
    for (const setting of [undefined, "false", "unexpected", "true", "on"]) {
      vi.stubEnv("ADAPTER_ENGINE", setting);
      for (const gate of [undefined, false]) {
        const options = { store, requireAuth, gate };
        const app = new Hono();
        mountAdapterRecordRoutes(app, options);
        expect(app.routes).toEqual([]);
        expect(createAdapterRecordRoutes(options).routes).toEqual([]);
      }
    }
  });

  it.each(["anonymous", "", "cron"])("requires an authenticated user on every route (%s)", async user => {
    const { app } = setup(user);
    for (const suffix of ["", "/search?q=entry", "/" + id(21)]) {
      expect((await app.request(path + suffix)).status).toBe(401);
    }
    expect((await app.request(path + "/reprocess", post(body))).status).toBe(401);
  });

  it("paginates within an owned feed across equal timestamps, newer inserts and a deleted boundary", async () => {
    const { get, store } = setup();
    store.records.push({ ...record(20), created_at: "2026-01-01T00:00:00.000002Z" });
    const first = await (await get("?feed_id=" + id(1) + "&limit=2")).json();
    expect(first.records.map(r => r.id)).toEqual([id(20), id(22)]);
    expect(first.has_more).toBe(true);
    store.records.push(record(26));
    store.records = store.records.filter(r => r.id !== id(22));
    const last = await (await get("?feed_id=" + id(1) + "&cursor=" + first.next_cursor)).json();
    expect(last).toEqual({ records: [expect.objectContaining({ id: id(21) })], has_more: false, next_cursor: null });
  });

  it("binds continuations to the owner, feed and search text", async () => {
    const { get } = setup();
    const start = "/search?q=entry&limit=1";
    const page = await (await get(start)).json();
    for (const url of ["?limit=1", "/search?q=listing", start + "&feed_id=" + id(1)]) {
      expect((await get(url + "&cursor=" + page.next_cursor)).status).toBe(400);
    }
    expect((await setup(other).get(start + "&cursor=" + page.next_cursor)).status).toBe(400);
    expect((await get(start + "&cursor=" + page.next_cursor)).status).toBe(200);
  });

  it("rejects malformed keyset positions before querying storage", async () => {
    const { get, store } = setup();
    const page = await (await get("?limit=1")).json();
    const position = JSON.parse(Buffer.from(page.next_cursor, "base64url").toString());
    const read = vi.spyOn(store, "listRecords");
    for (const change of [{ id: "invalid" }, { created_at: "2026-02-31T00:00:00.000001Z" }, { offset: 2 }]) {
      const cursor = Buffer.from(JSON.stringify({ ...position, ...change })).toString("base64url");
      expect((await get("?cursor=" + cursor)).status).toBe(400);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("returns only fixed fields and hides inaccessible children and parents", async () => {
    const { get, store } = setup();
    store.records.push(record(26, owner, 2, 12), record(27, owner, 1, 12), record(28, other), record(29, owner, 1, 13));
    const visible = { id: id(21), feed_id: id(1), binding_id: id(11), created_at: record(21).created_at,
      title: "Workshop listing", summary: "A bulletin entry" };
    expect(await (await get("/" + id(21))).json()).toEqual(visible);
    for (const suffix of ["", "/search?q=entry"]) {
      expect((await (await get(suffix)).json()).records.map(r => r.id)).toEqual([id(24), id(22), id(21)]);
    }
    for (const n of [23, 26, 27, 28, 29, 99]) expect((await get("/" + id(n))).status).toBe(404);
    for (const feed of [id(2), id(99)]) {
      expect((await get("?feed_id=" + feed)).status).toBe(404);
      expect((await get("/search?q=entry&feed_id=" + feed)).status).toBe(404);
    }
    store.records = [];
    expect(await (await get("?feed_id=" + id(1))).json()).toEqual({ records: [], has_more: false, next_cursor: null });
  });

  it.each(["?limit=0", "?limit=101", "?limit=1.5", "?limit=1&limit=2", "?cursor=", "?cursor=abcd!",
    "?cursor=" + "a".repeat(513), "?feed_id=x", "?user_id=other", "/search", "/search?q=%20", "/search?q=%00",
    "/search?q=" + "a".repeat(257), "/search?q=x&fields=internal_note", "/invalid"])("rejects invalid arguments %s", async suffix => {
    expect((await setup().get(suffix)).status).toBe(400);
  });

  it("caps a page at 100 rows and bounds text in the public projection", async () => {
    const { get, store } = setup();
    store.records = Array.from({ length: 101 }, (_, i) => ({ ...record(i + 100), title: "t".repeat(501), summary: "s".repeat(2050) }));
    const page = await (await get("?limit=100")).json();
    expect(page.records).toHaveLength(100);
    expect(page.has_more).toBe(true);
    expect(page.records[0].title).toHaveLength(500);
    expect(page.records[0].summary).toHaveLength(2048);
  });

  it("accepts concurrent retries once per owner and checks both parents on every replay", async () => {
    const { app, store } = setup();
    const send = (data: unknown) => app.request(path + "/reprocess", post(data));
    const results = await Promise.all([send(body), send(body)]);
    for (const response of results) {
      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({ request_id: id(30), status: "accepted" });
    }
    expect(store.requests.size).toBe(1);
    expect((await send({ ...body, feed_id: id(3), binding_id: id(13) })).status).toBe(409);
    for (const [feed, binding] of [[2, 12], [1, 12], [3, 11], [99, 99]]) {
      expect((await send({ ...body, feed_id: id(feed), binding_id: id(binding) })).status).toBe(404);
    }
    const second = setup(other, store);
    expect((await second.app.request(path + "/reprocess", post({ ...body, feed_id: id(2), binding_id: id(12) }))).status).toBe(202);
    expect(store.requests.size).toBe(2);
    store.bindings.delete(id(11));
    expect((await send(body)).status).toBe(404);
  });

  it("rejects malformed, oversized and undocumented reprocess inputs", async () => {
    const { app, store } = setup();
    for (const data of [{ ...body, owner_id: other }, { ...body, request_id: "bad" }, {}, null, []]) {
      expect((await app.request(path + "/reprocess", post(data))).status).toBe(400);
    }
    expect((await app.request(path + "/reprocess", { ...post(body), body: "{" })).status).toBe(400);
    expect((await app.request(path + "/reprocess", { ...post(body), headers: {} })).status).toBe(415);
    expect((await app.request(path + "/reprocess", post("a".repeat(1025)))).status).toBe(413);
    expect(store.requests.size).toBe(0);
  });
});
