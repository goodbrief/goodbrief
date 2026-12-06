import type { MiddlewareHandler } from "hono";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authRoutes } from "../routes/auth.js";
import { digestsRoutes } from "../routes/digests.js";
import { useBaselineDatabase } from "../test/baselineDatabase.js";
import { createEdition, createModule, importLegacy, previewEdition, updateModule } from "./service.js";
import { moduleInput } from "./store.js";
import type { ImageSelector, ModuleInput } from "./types.js";
import type { WeatherLocation, TickerItem } from "../lib/weather-stocks.js";

const state = vi.hoisted(() => ({ db: null as Pool, owner: "", cache: vi.fn() }));
vi.mock("../middleware/auth.js", async importOriginal => ({
  ...await importOriginal<typeof import("../middleware/auth.js")>(),
  requireAuth: (async (c, next) => { c.set("userId", state.owner); c.set("userEmail", "reader@example.com"); await next(); }) satisfies MiddlewareHandler,
}));
vi.mock("../lib/db.js", () => ({
  getPool: () => state.db,
  query: (sql: string, args: unknown[]) => state.db.query(sql, args),
  queryOne: async (sql: string, args: unknown[]) => (await state.db.query(sql, args)).rows[0],
  queryRows: async (sql: string, args: unknown[]) => (await state.db.query(sql, args)).rows,
}));
vi.mock("../lib/secrets.js", () => ({ getSecret: async () => "fixture" }));
vi.mock("../lib/llm.js", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/llm.js")>(),
  callLLM: async () => ({ text: "A finding [[1]]." }),
}));
vi.mock("../lib/imageCache.js", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/imageCache.js")>(), cacheImageViaDirectFetch: state.cache,
}));
vi.mock("../lib/weather-stocks.js", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/weather-stocks.js")>(),
  fetchWeatherData: (locations: WeatherLocation[]) => locations.map(({ city }) => ({ city, days: [] })),
  fetchStockData: (tickers: TickerItem[]) => tickers.map(({ label }) => ({ label })),
}));

const oldLocation = { id: "first", city: "First", lat: 0, lon: 0 };
const newLocation = { id: "second", city: "Second", lat: 1, lon: 2 };
const oldTicker = { symbol: "ONE", label: "First" };
const newTicker = { symbol: "TWO", label: "Second" };
async function saveSidebar(locations: WeatherLocation[], tickers: TickerItem[]) {
  const response = await authRoutes.request("/preferences", {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ weather: { locations }, market_watchlist: { tickers } }),
  });
  expect(response.status).toBe(200);
}

async function generate(body = {}) {
  const response = await digestsRoutes.request("/generate", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ digestType: "morning", force: true, ...body }),
  });
  expect(response.status).toBe(200);
  const [result] = (await response.json()).results;
  expect(result).toMatchObject({ status: "ok", articleCount: 1 });
  const saved = await state.db.query("SELECT content FROM digests WHERE id=$1 AND user_id=$2", [result.digestId, state.owner]);
  return JSON.parse(saved.rows[0].content);
}

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("recap section delivery", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { state.db = db; });
  let sequence = 0;
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-11T06:00:00Z"));
    state.owner = "fixture-" + ++sequence;
    await state.db.query("INSERT INTO profiles(user_id,preferences) VALUES ($1,$2)", [state.owner, {
      time_zone: "UTC", recap_extras: { morning: {
        weather: { enabled: true, locations: "all", forecastDays: 2 },
        stocks: { enabled: true, tickers: "all", timeframe: "1w" },
      } },
    }]);
    const feed = await state.db.query("INSERT INTO feeds(user_id,feed_type,title,url) VALUES ($1,'rss','Sample',$2) RETURNING id",
      [state.owner, "https://example.test/sample"]);
    await state.db.query(`INSERT INTO articles(user_id,feed_id,title,content,url,created_at,published_at)
      VALUES ($1,$2,'Sample update',$3,'https://example.test/story',$4,$4)`, [state.owner, feed.rows[0].id,
      '<img src="https://example.test/a"><img src="https://example.test/b"><img src="https://example.test/c">', "2026-11-11T02:00:00Z"]);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); state.cache.mockReset(); });

  it.each(["legacy", "imported", "weather only"])("delivers the %s recap email in legacy order", async mode => {
    const hasMarkets = mode !== "weather only";
    await saveSidebar([oldLocation], hasMarkets ? [oldTicker] : []);
    await state.db.query(`UPDATE profiles SET preferences=preferences || $2 WHERE user_id=$1`,
      [state.owner, { recaps: { morning: { emailEnabled: true } } }]);
    if (mode !== "legacy") await importLegacy(state.owner, { dryRun: false });
    const send = vi.fn().mockResolvedValue(new Response());
    vi.stubGlobal("fetch", send);
    const saved = await generate();
    if (mode !== "legacy") {
      expect(saved.widgets).toMatchObject([
        { renderer: "weather", placement: "after_body" },
        ...(hasMarkets ? [{ renderer: "markets", placement: "after_body" }] : []),
      ]);
    } else {
      expect(saved.widgets).toBeUndefined();
    }
    expect(send).toHaveBeenCalledTimes(1);
    const { html, text } = JSON.parse(send.mock.calls[0][1].body);
    expect(text.includes("Markets (snapshot")).toBe(hasMarkets);
    expect(html.match(/A finding|☀️ Weather|📈 Markets|>Sources</g)).toEqual([
      "A finding", "☀️ Weather", ...(hasMarkets ? ["📈 Markets"] : []), ">Sources<",
    ]);
  });

  it("keeps one-off cited images after importing recurring editions", async () => {
    const image = "https://example.test/api/storage/cached-image/sample.png";
    await state.db.query("UPDATE articles SET image_url=$2 WHERE user_id=$1", [state.owner, image]);
    const request = { customPrompt: "Summarize the sample." };
    const before = await generate(request);
    await importLegacy(state.owner, { dryRun: false });
    const after = await generate(request);
    expect(before.refs[0].imageUrl).toBe(image);
    expect(after).toEqual(before);
  });

  it("keeps edition source filters on a one-off using legacy presentation", async () => {
    await importLegacy(state.owner, { dryRun: false });
    await state.db.query("UPDATE profiles SET preferences=preferences || $2 WHERE user_id=$1",
      [state.owner, { recap_source_filters: { include_rss: false } }]);
    await state.db.query("UPDATE feeds SET extraction_config=$2 WHERE user_id=$1",
      [state.owner, { recap_section: "sample_gallery" }]);
    const response = await digestsRoutes.request("/generate", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customPrompt: "Summarize the sample." }),
    });
    expect((await response.json()).results).toMatchObject([{ status: "empty" }]);
  });

  it.each(["shared", "unmarked", "edition edit"])("previews and publishes the %s widget selection after a sidebar change", async mode => {
    await saveSidebar([oldLocation], [oldTicker]);
    const { editions, modules } = await importLegacy(state.owner, { dryRun: false });
    const edition = editions.find(row => row.key === "morning");
    const widgets = modules.filter(row => row.edition_id === edition.id && row.kind === "data_widget");
    expect(widgets.map(row => row.widget_config.selection)).toEqual(["shared", "shared"]);
    if (mode === "unmarked") {
      await state.db.query("UPDATE recap_modules SET widget_config=widget_config-'selection' WHERE edition_id=$1 AND kind='data_widget'", [edition.id]);
    }
    if (mode === "edition edit") {
      for (const module of widgets) {
        const config = module.widget_config;
        const widget_config = "locations" in config ? { ...config, locations: [newLocation] } : { ...config, tickers: [newTicker] };
        const draft = { ...moduleInput(module), widget_config } as ModuleInput;
        const preview = await previewEdition(state.owner, edition.id, { draft: { edition: { key: edition.key, label: edition.label }, modules: [draft] } });
        expect(preview.rendered_widgets[0].config).toEqual({ ...widget_config, selection: "explicit" });
        const saved = await updateModule(state.owner, module.id, { widget_config }, module.version, "ui");
        expect(saved.widget_config.selection).toBe("explicit");
      }
      await saveSidebar([], []);
    } else {
      await saveSidebar([newLocation], [newTicker]);
    }
    const preview = await previewEdition(state.owner, edition.id);
    expect(preview.rendered_widgets.map(w => w.config)).toMatchObject([
      { locations: [newLocation], forecastDays: 2 }, { tickers: [newTicker], timeframe: "1w" },
    ]);
    expect(await generate()).toMatchObject({ weather: [{ city: newLocation.city }], stocks: [{ label: newTicker.label }] });
    if (mode === "unmarked") {
      const weather = widgets.find(w => w.renderer === "weather");
      const { selection: _selection, ...oldConfig } = weather.widget_config;
      const updated = await updateModule(state.owner, weather.id, { widget_config: { ...oldConfig, forecastDays: 4 } }, weather.version, "ui");
      expect(updated.widget_config.selection).toBe("shared");
      expect((await previewEdition(state.owner, edition.id)).rendered_widgets[0].config).toMatchObject({ locations: [newLocation], forecastDays: 4 });
      await saveSidebar([], []);
      expect(await generate()).toMatchObject({ weather: [], stocks: [], widgets: [] });
    }
  });

  it("publishes later sections after a malformed stored selector and records partial image failures once", async () => {
    const edition = await createEdition(state.owner, { key: "morning", label: "Morning" }, "ui");
    const selector: ImageSelector = { from: ["content_images"], mode: "gallery", dedupe: "url", max_per_item: 3, max_total: 3 };
    const invalid = await createModule(state.owner, edition.id, { key: "invalid_gallery", title: "First", kind: "images", renderer: "image_gallery",
      inputs: { sources: {}, claim: "exclusive" }, image_selector: selector }, "ui");
    await state.db.query("UPDATE recap_modules SET image_selector=image_selector-'from' WHERE id=$1", [invalid.id]);
    await createModule(state.owner, edition.id, { key: "sample_gallery", title: "Gallery", kind: "images", renderer: "image_gallery", image_selector: selector }, "ui");
    await createModule(state.owner, edition.id, { key: "sample_list", title: "List", kind: "custom", renderer: "list",
      custom_ref: { declarative: { template: "Sample list." } } }, "ui");
    const preview = await previewEdition(state.owner, edition.id);
    expect(preview.notes).toEqual(["Skipped invalid image selector in module invalid_gallery"]);
    expect(preview.modules.find(m => m.key === "sample_gallery").matched_count).toBe(1);
    expect(state.cache).not.toHaveBeenCalled();
    const cached = "https://example.test/cached.png";
    state.cache.mockRejectedValueOnce(new Error("unpublished detail")).mockRejectedValueOnce(new Error("unpublished detail")).mockResolvedValueOnce(cached);
    const saved = await generate();
    expect(saved.module_notes).toEqual(["Skipped invalid image selector in module invalid_gallery", "Some images unavailable in module sample_gallery"]);
    expect(saved.refs[0].gallery).toEqual([expect.objectContaining({ url: cached })]);
    expect(saved.text).toContain("Sample list.");
    expect(state.cache).toHaveBeenCalledTimes(3);
  });
});
