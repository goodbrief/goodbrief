import { randomUUID } from "node:crypto";
import type { Hono } from "hono";
import type { Pool } from "pg";
import { expect } from "vitest";
import { hashOpaque } from "../../../lib/mcpAuth.js";

export async function checkLibrary(app: Hono, pool: Pool, owner: string, feed: string, article: string, title: string) {
  const token = randomUUID(), client = randomUUID();
  await pool.query("INSERT INTO mcp_oauth_clients(client_id,client_name,redirect_uris) VALUES ($1,'Fixture','[]')", [client]);
  await pool.query("INSERT INTO mcp_user_settings(user_id,enabled) VALUES ($1,true)", [owner]);
  await pool.query(`INSERT INTO mcp_oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,scope,
    write_permissions,access_expires_at,refresh_expires_at)
    VALUES ($1,$2,$3,$4,'articles:read','{sources}',now()+interval '1 hour',now()+interval '1 hour')`,
    [owner, client, hashOpaque(token), hashOpaque(randomUUID())]);

  async function rpc(method: string, params?: unknown) {
    const response = await app.request("/mcp", { method: "POST", headers: {
      Authorization: "Bearer " + token, "Content-Type": "application/json",
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    expect(response.status).toBe(200);
    const { result, error } = await response.json();
    expect(error).toBeUndefined();
    expect(result.isError).toBeUndefined();
    return result;
  }
  async function call(name: string, args = {}) {
    return (await rpc("tools/call", { name, arguments: args })).structuredContent;
  }
  const names = (await rpc("tools/list")).tools.map(t => t.name);
  expect(names).toEqual(expect.arrayContaining(["describe_library", "list_library_records", "search", "fetch"]));
  expect(names.filter(name => name.includes("adapter"))).toEqual([]);
  const collections = (await call("describe_library")).collections.map(c => c.collection);
  expect(collections).toContain("newsletter");
  expect(collections).not.toContain("adapter_record");

  const { records } = await call("list_library_records", { collection: "newsletter", feed_id: feed, query: title });
  expect(records).toMatchObject([{ title, article_id: article }]);
  const resource = await call("fetch", { uri: records[0].uri });
  expect(JSON.parse(resource.content)).toMatchObject({ article_id: article, subject: title, status: "done" });
  const search = await call("search", { query: title });
  expect(search.results.map(r => r.uri)).toEqual(expect.arrayContaining([records[0].uri, "goodbrief://article/" + article]));
}

export async function checkMetricLookups(pool: Pool, owner: string, title: string) {
  const { syncStoryMetrics } = await import("../../../lib/storyMetrics.js");
  const metric = { title, datasets: [{ key: "series", title, dimensions: ["Lamps"] }] };
  const { rows: [story] } = await pool.query(`INSERT INTO stories(user_id,name,story_type,metric_config)
    VALUES ($1,$2,'data',$3) RETURNING *`, [owner, title, metric]);
  const result = await syncStoryMetrics("fixture", { ...story, signal: new AbortController().signal }, true);
  expect(result).toMatchObject({ status: "unchanged", datasets: [
    { datasetKey: "main", reason: "no new data" },
    { datasetKey: "series", reason: "Lamps: no new data" },
  ] });
}
