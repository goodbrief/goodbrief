import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Pool } from "pg";
import { authoringService } from "../../adapterEngine/authoring/service.js";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { executeMcpTool, listMcpTools } from "../mcpTools.js";
import { withInternalUserRequest } from "../internalUserRequest.js";
import { feedsRoutes } from "../../routes/feeds.js";
import { authRoutes } from "../../routes/auth.js";
import { digestsRoutes } from "../../routes/digests.js";
import { fetchStockData } from "../weather-stocks.js";
import { createModule, listEditions } from "../../recapModules/service.js";
import { generalPreferenceKeys, ignoredGeneralPreferenceKeys } from "../settingsFields.js";
import { SAVED_KEY } from "../keySettings.js";

const state = vi.hoisted(() => ({db:null as Pool|null}));
vi.mock("../db.js",()=>({
  getPool:()=>state.db, query:(sql:string,args:unknown[])=>state.db.query(sql,args),
  queryOne:async(sql:string,args:unknown[])=>(await state.db.query(sql,args)).rows[0],
  queryRows:async(sql:string,args:unknown[])=>(await state.db.query(sql,args)).rows,
}));
vi.mock("../marketQuotes.js",async importOriginal => ({...await importOriginal<object>(),marketInstrumentType:async()=>"index"}));
// Exercise the generator and profile reads with a fixed candidate and offline providers.
vi.mock("../recapCandidates.js", () => ({
  fetchRecapCandidates: async (_owner: string, _start: Date, _end: Date, signalOnly: boolean) =>
    signalOnly ? [] : [{ title: "Sample article", content: "Sample finding.", feed_type: "rss" }],
}));
vi.mock("../llm.js", async original => ({
  ...await original<object>(), callLLM: async () => ({ text: "Sample finding [[1]]." }),
}));
vi.mock("../weather-stocks.js", async original => ({
  ...await original<object>(), fetchStockData: vi.fn(async () => []),
}));
const rights=new Set(["settings","ai_actions","sources"]);
const scopes=new Set(["settings:read"]);
const call=(owner:string,name:string,args={})=>executeMcpTool(owner,scopes,name,args,rights);

it("discovers settings aliases alongside adapter authoring with independent grants", () => {
  const scopes = new Set(["settings:read", "articles:read"]);
  const discover = (permissions: string[]) =>
    listMcpTools(scopes, new Set(permissions), undefined, authoringService).map(tool => tool.name);

  const settingsOnly = discover(["settings", "ai_actions"]);
  expect(settingsOnly).toEqual(expect.arrayContaining(["settings_update", "update_user_settings"]));
  expect(settingsOnly).not.toContain("propose_adapter");

  const sourcesOnly = discover(["sources"]);
  expect(sourcesOnly).toContain("propose_adapter");
  expect(sourcesOnly).not.toContain("settings_update");
  expect(sourcesOnly).not.toContain("update_user_settings");

  const combined = discover(["settings", "ai_actions", "sources"]);
  expect(combined).toEqual(expect.arrayContaining(["settings_update", "update_user_settings", "propose_adapter"]));
  expect(new Set(combined).size).toBe(combined.length);
});

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("settings field parity",()=>{
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL,pool=>{state.db=pool;});
  const seed=(owner:string,preferences={})=>state.db.query("INSERT INTO profiles(user_id,preferences) VALUES($1,$2)",[owner,preferences]);
  const stored=async(owner:string)=>(await state.db.query("SELECT preferences FROM profiles WHERE user_id=$1",[owner])).rows[0].preferences;
  async function generalPatch(owner: string) {
    const app = new Hono().route("/api/auth", authRoutes);
    const server = createServer(getRequestListener(request =>
      withInternalUserRequest(owner, request, async () => app.fetch(request)), {overrideGlobalObjects: false}));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    onTestFinished(() => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth/preferences`;
    return async (body: unknown, rawBody?: string) => {
      const response = await fetch(url, {method: "PATCH", headers: {"Content-Type": "application/json"}, body: rawBody ?? JSON.stringify(body)});
      return {status: response.status, body: await response.json()};
    };
  }

  it("checks partial MCP model changes against the saved speech provider", async () => {
    const owner = "fixture-speech";
    const tts = {provider: "gemini", voice: "Saved"};
    await seed(owner, {tts});
    const update = (model: string) => call(owner, "settings_update", {settings: {tts: {model}}});
    await expect(update("retired")).rejects.toThrow("400");
    expect(await stored(owner)).toEqual({tts});
    const model = "gemini-3.8-flash-lite-tts";
    await update(model);
    expect(await call(owner, "settings_get")).toMatchObject({settings: {tts: {...tts, model}}});
  });

  it("preserves the active location and forecast cache on locations-only HTTP patches", async () => {
    const owner = "fixture-general-weather";
    const location = {id: "sample", city: "Sample", lat: 0, lon: 0};
    const cache = [{locationId: location.id, days: [{maxTemp: 12}]}];
    const weather = {locations: [location], activeLocationId: location.id, cache};
    await seed(owner, {weather});
    const patch = await generalPatch(owner);
    const {version} = await call(owner, "recap_get_weather") as {version: string};
    const locations = [{...location, city: "Updated sample"}];
    expect(await patch({weather: {locations}})).toEqual({status: 200, body: {success: true}});
    expect((await patch({expected_version: version, weather: {locations: []}, theme: "apple"})).status).toBe(409);
    expect(await stored(owner)).toEqual({weather: {...weather, locations}});
    // Full legacy payloads may echo an older cache alongside editable fields.
    const current = await call(owner, "recap_get_weather") as {version: string};
    expect((await patch({expected_version: current.version, weather: {locations: [], activeLocationId: "", cache: []}})).status).toBe(200);
    expect(await stored(owner)).toEqual({weather: {locations: [], activeLocationId: "", cache}});
  });

  it("merges HTTP watchlist display and per-symbol choices while replacing list membership", async () => {
    const owner = "fixture-general-watchlist";
    const ticker = {symbol: "ONE", label: "One", type: "index", offHoursMode: "custom", futuresSymbol: "ONE=F"};
    const removed = {symbol: "TWO", label: "Two", type: "stock"};
    const watchlist = {tickers: [ticker, removed], timeframe: "1w", showMinMax: true};
    await seed(owner, {market_watchlist: watchlist});
    const patch = await generalPatch(owner);
    expect((await patch({market_watchlist: {showMinMax: false}})).status).toBe(200);
    expect(await stored(owner)).toEqual({market_watchlist: {...watchlist, showMinMax: false}});
    expect((await patch({market_watchlist: {tickers: [{symbol: "ONE", label: "Updated"}]}})).status).toBe(200);
    expect(await stored(owner)).toEqual({market_watchlist: {tickers: [{...ticker, label: "Updated"}], timeframe: "1w", showMinMax: false}});
    expect((await patch({market_watchlist: {tickers: [{...removed, symbol: "ONE", offHoursMode: "off"}]}})).status).toBe(200);
    expect((await stored(owner)).market_watchlist.tickers).toEqual([{...removed, symbol: "ONE", offHoursMode: "off"}]);
    expect((await patch({market_watchlist: {tickers: []}})).status).toBe(200);
    expect(await stored(owner)).toEqual({market_watchlist: {tickers: [], timeframe: "1w", showMinMax: false}});
  });

  it("drops unknown, retired and prototype top-level keys on general HTTP patches while saving known keys", async () => {
    const owner = "fixture-general-unknown";
    await seed(owner);
    const patch = await generalPatch(owner);
    expect(await patch({
      recaps: {morning: {enabled: true}},
      recap_extras: {morning: {weather: {enabled: true}}},
      zzz_unknown_key: {nested: [1, 2]},
      theme: "apple",
    })).toEqual({status: 200, body: {success: true}});
    expect(await stored(owner)).toEqual({theme: "apple"});

    expect(await patch({recaps: [1], recap_extras: null, zzz_unknown_key: "ignored"})).toEqual({status: 200, body: {success: true}});
    expect(await stored(owner)).toEqual({theme: "apple"});

    const protoPayload = '{"__proto__":{"polluted":true},"constructor":{"polluted":true},"prototype":{"polluted":true},"colorMode":"dark"}';
    expect(await patch(undefined, protoPayload)).toEqual({status: 200, body: {success: true}});
    expect(await stored(owner)).toEqual({theme: "apple", colorMode: "dark"});
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    for (const invalid of ["[]", "null", '"text"', "42", "{bad"]) {
      expect((await patch(undefined, invalid)).status).toBe(400);
    }
    expect(await stored(owner)).toEqual({theme: "apple", colorMode: "dark"});
  });

  it("accepts and handles every key in the general preference allow-list", async () => {
    const samples: Record<string, unknown> = {
      theme: "apple",
      colorMode: "dark",
      model_preferences: {digest: "gemini-3.8-flash"},
      custom_prompts: {crawler_diff: "Sample prompt"},
      time_zone: "UTC",
      recap_output_language: "en",
      recap_source_filters: {include_rss: true, include_x: "all"},
      youtube_episode_recap: {enabled: true, emailEnabled: false},
      podcast_episode_recap: {enabled: true, emailEnabled: true},
      podcast_stt: {provider: "gemini", model: "gemini-3.8-flash"},
      tts: {provider: "xai", voice: "ara"},
      ai_fallback: {gemini_paid_on_429: true, openrouter_on_429: false},
      llm_caps: {own_gemini_daily_calls: 25},
      top_stories_enabled: true,
      weather: {locations: [{id: "loc1", city: "Sample", lat: 10, lon: 20}]},
      market_tickers: [{symbol: "ONE", label: "One"}],
      market_watchlist: {tickers: [{symbol: "TWO", label: "Two", type: "index"}], timeframe: "1w", showMinMax: true},
      sidebar_sections: {feeds: true, navOrder: ["feeds"], navHidden: []},
      newsletter_config: {inbound_email_domain: "news.example.com"},
      dismissed_digests: {"00000000-0000-4000-8000-000000000001": true},
      api_keys: {gemini_free_tier: true},
      expected_version: "dynamic",
      last_seen_digest_id: "00000000-0000-4000-8000-000000000002",
      byok_only: true,
    };
    expect(Object.keys(samples).sort()).toEqual([...generalPreferenceKeys].sort());

    for (const [key, value] of Object.entries(samples)) {
      const owner = `fixture-allow-${key}`;
      await seed(owner);
      const patch = await generalPatch(owner);
      if (key === "expected_version") {
        const version = (await state.db.query("SELECT xmin::text AS version FROM profiles WHERE user_id=$1", [owner])).rows[0].version;
        expect(await patch({expected_version: version, theme: "swiss"})).toEqual({status: 200, body: {success: true}});
        expect(await stored(owner)).toEqual({theme: "swiss"});
        expect((await patch({expected_version: "1", theme: "apple"})).status).toBe(409);
        expect(await stored(owner)).toEqual({theme: "swiss"});
      } else if (ignoredGeneralPreferenceKeys.has(key)) {
        expect(await patch({[key]: value})).toEqual({status: 200, body: {success: true}});
        expect(await stored(owner)).toEqual({});
      } else if (key === "market_tickers") {
        expect(await patch({[key]: value})).toEqual({status: 200, body: {success: true}});
        expect(await stored(owner)).toEqual({market_watchlist: {tickers: [{symbol: "ONE", label: "One", type: "index"}]}});
      } else {
        expect(await patch({[key]: value})).toEqual({status: 200, body: {success: true}});
        expect(await stored(owner)).toEqual({[key]: value});
      }
    }
  });

  it("still rejects invalid weather and watchlist payloads on general HTTP patches", async () => {
    const owner = "fixture-general-widget-invalid";
    await seed(owner);
    const patch = await generalPatch(owner);
    expect((await patch({weather: {locations: [{id: "x", city: "Sample", lat: 91, lon: 0}]}, theme: "apple", zzz_unknown_key: 1})).status).toBe(400);
    expect((await patch({market_watchlist: {tickers: [{symbol: "ONE", label: "One"}, {symbol: "ONE", label: "Dup"}]}, theme: "apple"})).status).toBe(400);
    expect((await patch({market_watchlist: {unexpected: true}, theme: "apple"})).status).toBe(400);
    expect(await stored(owner)).toEqual({});
  });

  it("redacts secrets on GET /auth/profile while returning saved preferences", async () => {
    const owner = "fixture-profile-read";
    await seed(owner, {
      theme: "swiss",
      api_keys: {gemini: "fixture-secret"},
      newsletter_config: {resend_api_key: "fixture-mail", inbound_email_domain: "news.example.com"},
      market_watchlist: {tickers: [{symbol: "ONE", label: "One", type: "index"}], timeframe: "1w", showMinMax: true},
    });
    const request = new Request("https://internal.invalid/profile");
    const response = await withInternalUserRequest(owner, request, async () => authRoutes.fetch(request));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      display_name: null,
      preferences: {
        theme: "swiss",
        newsletter_config: {resend_api_key: SAVED_KEY, inbound_email_domain: "news.example.com"},
        market_watchlist: {tickers: [{symbol: "ONE", label: "One", type: "index"}], timeframe: "1w", showMinMax: true},
        market_tickers: [{symbol: "ONE", label: "One"}],
      },
    });
  });

  it("routes per-edition models and prompts away from aggregate settings", async () => {
    const owner = "fixture-edition-fields";
    await seed(owner);
    await state.db.query("INSERT INTO recap_editions(user_id,key,label,enabled,email_enabled,period_mode,deduplicate) VALUES ($1,'sample','Sample',true,false,'default',false)", [owner]);
    const patch = await generalPatch(owner);
    for (const key of ["sample", "morning", "custom"]) {
      expect((await patch({model_preferences: {[key]: "sample-model"}})).status).toBe(400);
      await expect(call(owner, "settings_update", {settings: {custom_prompts: {[key]: "Sample prompt"}}})).rejects.toThrow("edition");
    }
    expect(await stored(owner)).toEqual({});
  });

  it("conflicts the entire HTTP patch if a forecast refresh commits after its snapshot", async () => {
    const owner = "fixture-general-conflict";
    const weather = {locations: [], cache: []};
    await seed(owner, {weather});
    const patch = await generalPatch(owner);
    const refresh = await state.db.connect();
    let pending: ReturnType<typeof patch>;
    try {
      await refresh.query("BEGIN");
      const {rows: [writer]} = await refresh.query(
        "UPDATE profiles SET preferences=jsonb_set(preferences, '{weather,cache}', '[{}]') WHERE user_id=$1 RETURNING pg_backend_pid() AS pid", [owner]);
      pending = patch({weather: {locations: []}, theme: "apple"});
      await vi.waitFor(async () => {
        const {rows} = await state.db.query("SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))", [writer.pid]);
        expect(rows).toHaveLength(1);
      }, {timeout: 3000});
      await refresh.query("COMMIT");
    } catch (error) {
      await refresh.query("ROLLBACK");
      throw error;
    } finally {
      refresh.release();
    }
    expect((await pending).status).toBe(409);
    expect(await stored(owner)).toEqual({weather: {...weather, cache: [{}]}});
  });

  it("translates legacy tickers in both directions and preserves canonical choices",async()=>{
    const owner="fixture-watchlist";
    await seed(owner,{market_tickers:[{symbol:"OLD",label:"Old"}],market_watchlist:{tickers:[{symbol:"ONE",type:"stock",label:"First",offHoursMode:"off"}],showMinMax:false}});
    const tickers=[{symbol:"ONE",label:"R".repeat(120)},{symbol:"TWO",label:"Second"}];
    await call(owner,"update_user_settings",{settings:{market_tickers:tickers}});
    expect((await stored(owner)).market_watchlist).toEqual({tickers:[{...tickers[0],type:"stock",offHoursMode:"off"},{...tickers[1],type:"index"}],showMinMax:false});
    expect(await call(owner,"settings_get")).toMatchObject({settings:{market_tickers:tickers}});
    await expect(call(owner,"settings_update",{settings:{top_stories_enabled:false,market_tickers:[tickers[0],tickers[0]]}})).rejects.toThrow("400");
    expect(await stored(owner)).not.toHaveProperty("top_stories_enabled");
    await call(owner,"update_user_settings",{settings:{market_tickers:[]}});
    expect(await call(owner,"settings_get")).toMatchObject({settings:{market_tickers:[]}});
    const patch=new Request("https://internal.invalid/preferences",{method:"PATCH",body:JSON.stringify({market_tickers:tickers})});
    expect((await withInternalUserRequest(owner,patch,async()=>authRoutes.fetch(patch))).status).toBe(200);
    const readProfile=new Request("https://internal.invalid/profile");
    const response=await withInternalUserRequest(owner,readProfile,async()=>authRoutes.fetch(readProfile));
    expect(await response.json()).toMatchObject({preferences:{market_tickers:tickers}});
    expect((await stored(owner)).market_tickers).toEqual([{symbol:"OLD",label:"Old"}]);
  });
  it.each(["recap_update_watchlist", "update_user_settings"])(
    "passes tickers from %s to the sidebar profile and the recap generator", async tool => {
      const owner = "fixture-" + tool;
      const ticker = {symbol: "TEST", label: "Sample index", type: "index"};
      const legacyTicker = {symbol: ticker.symbol, label: ticker.label};
      await seed(owner, {
        market_tickers: [{symbol: "OLD", label: "Old index"}],
      });
      const morning = (await listEditions(owner)).find(e => e.key === "morning")!;
      await createModule(owner, morning.id, {
        key: "markets", title: "Markets", kind: "data_widget", renderer: "markets", placement: "after_body",
        inputs: {sources: {}, claim: "shared", require_summary: false},
        widget_config: {selection: "shared", tickers: [], timeframe: "1w", timeframe2: null},
      }, "ui");
      const {version} = await call(owner, "recap_get_watchlist") as {version: string};
      const settings = tool === "recap_update_watchlist"
        ? {market_watchlist: {tickers: [ticker]}}
        : {market_tickers: [legacyTicker]};
      await call(owner, tool, {settings, expected_version: version});

      const profile = new Request("https://internal.invalid/profile");
      const response = await withInternalUserRequest(owner, profile, async () => authRoutes.fetch(profile));
      expect(await response.json()).toMatchObject({preferences: {market_watchlist: {tickers: [ticker]}}});
      expect((await stored(owner)).market_tickers).toEqual([{symbol: "OLD", label: "Old index"}]);

      vi.mocked(fetchStockData).mockClear();
      const generate = new Request("https://internal.invalid/generate", {
        method: "POST", body: JSON.stringify({digestType: "morning"}),
      });
      const recap = await withInternalUserRequest(owner, generate, async () => digestsRoutes.fetch(generate));
      expect(await recap.json()).toMatchObject({results: [{status: "ok"}]});
      expect(fetchStockData).toHaveBeenCalledExactlyOnceWith([ticker], "1w", null);
    },
  );
  it.each(["settings_update", "recap_update_weather"])("%s preserves hidden weather and edition fields and fences races", async tool => {
    const owner = "fixture-weather-" + tool;
    const location = {id: "first", city: "Sample", lat: 0, lon: 0};
    const cache = [{locationId: location.id, days: [{date: "2026-01-01", maxTemp: 12}]}];
    await seed(owner, {weather: {locations: [location], activeLocationId: location.id, cache},
      recap_extras: {morning: {weather: {enabled: false, forecastDays: 5}}, other: {stocks: {enabled: true}}}});
    const aggregate = await call(owner, "settings_get") as {settings: {weather: object; recap_extras: object}};
    expect(aggregate.settings.weather).toEqual({locations: [location]});
    expect(aggregate.settings.recap_extras).toBeUndefined();
    const before = await call(owner, "recap_get_weather") as {version: string};
    const editedLocation = {...location, city: "Updated sample"};
    const settings = {weather: {locations: [editedLocation]}};
    await call(owner, tool, {expected_version: before.version, settings});
    await expect(call(owner, tool, {expected_version: before.version,
      settings})).rejects.toThrow("409");
    const saved=await stored(owner);
    expect(saved.weather).toEqual({activeLocationId: location.id, cache, locations: [editedLocation]});
    expect(saved.recap_extras).toEqual({morning:{weather:{enabled:false,forecastDays:5}},other:{stocks:{enabled:true}}});
    const read=await call(owner,"recap_get_weather") as {version:string;settings:object};
    expect(read.settings).not.toHaveProperty("weather.cache");
    const body = {expected_version: read.version, settings};
    const request=new Request("https://internal.invalid/preferences/fields/weather",{method:"PATCH",body:JSON.stringify(body)});
    const writes=await Promise.all([withInternalUserRequest(owner,request,async()=>(await authRoutes.fetch(request)).status),
      call(owner,"recap_update_weather",body).then(()=>200,err=>String(err).includes("409")?409:500)]);
    expect(writes.sort()).toEqual([200,409]);
    expect(await stored(owner)).toEqual({
      weather: saved.weather,
      recap_extras: {morning: {weather: {enabled: false, forecastDays: 5}}, other: saved.recap_extras.other},
    });
  });
  it("separates provider presence from aggregate reads and requires affirmative read consent",async()=>{
    const owner="fixture-presence";
    await seed(owner,{api_keys:{gemini:"fixture",xai:"",unknown:"fixture"}});
    expect(await call(owner,"connection_get_provider_status")).toMatchObject({providers:{gemini:true,xai:false}});
    expect(JSON.stringify(await call(owner,"connection_get_provider_status"))).not.toContain("fixture");
    await expect(executeMcpTool(owner,new Set(),"connection_get_provider_status",{},rights)).rejects.toThrow("settings:read");
    expect(await call(owner,"settings_get")).not.toHaveProperty("settings.api_keys");
    expect(listMcpTools(scopes,rights).find(t=>t.name==="update_user_settings")?._meta).toMatchObject({deprecated:true,replacement:"settings_update"});
    for(const name of ["update_user_settings","settings_update","model_update_caps"]) {
      expect(listMcpTools(scopes,new Set(["settings"])).some(t=>t.name===name)).toBe(false);
    }
  });
  it("keeps automatic cleanup disabled on cadence-only delivery edits",async()=>{
    const owner="fixture-cadence";
    await seed(owner);
    await call(owner,"source_update_health",{cadence:"quarterly",auto_apply:false});
    await call(owner,"delivery_update_review_cadence",{cadence:"weekly"});
    expect((await state.db.query("SELECT cadence,auto_apply FROM source_health_settings WHERE user_id=$1",[owner])).rows[0]).toEqual({cadence:"weekly",auto_apply:false});
  });
  it("protects projected story switches and returns an editable source cadence",async()=>{
    const owner="fixture-source";
    await seed(owner);
    const source=(await state.db.query("INSERT INTO feeds(user_id,title,url,feed_type,extraction_config) VALUES($1,'Sample','https://example.com/source','crawler',$2) RETURNING id",
      [owner,{schedule:"weekly",hour:0,image_providers:{il:{pattern:"sample",hidden:"fixture-private"}},remove_tags:["footer"]}])).rows[0];
    const list=await executeMcpTool(owner,new Set(["articles:read"]),"source_list");
    expect(list).toMatchObject({feeds:[{processing_settings:{frequency:"weekly",hour:0,image_providers:{il:{pattern:"sample"}},remove_tags:["footer"]}}]});
    expect(JSON.stringify(list)).not.toContain("fixture-private");
    await call(owner,"source_update",{feed_id:source.id,show_in_all_articles:false});
    await state.db.query("INSERT INTO stories(user_id,name,update_feed_id) VALUES($1,'Sample',$2)",[owner,source.id]);
    await expect(call(owner,"source_update",{feed_id:source.id,show_in_all_articles:true})).rejects.toThrow("update_story");
    const request=new Request("https://internal.invalid/"+source.id,{method:"PATCH",body:JSON.stringify({exclude_from_all:false})});
    expect((await withInternalUserRequest(owner,request,async()=>feedsRoutes.fetch(request))).status).toBe(409);
    expect((await state.db.query("SELECT exclude_from_all FROM feeds WHERE id=$1",[source.id])).rows[0].exclude_from_all).toBe(true);
  });
  it("patches only edition email fields and preserves provider configuration on inbox edits",async()=>{
    const owner="fixture-delivery";
    await seed(owner,{recaps:{sample:{enabled:true,customPrompt:"sample"}},newsletter_config:{resend_api_key:"fixture-private"}});
    const current=await call(owner,"delivery_get_settings") as {version:string;settings:object};
    expect(current.settings).toEqual({});
    await expect(call(owner,"delivery_update_recap_email",{expected_version:current.version,settings:{recaps:{sample:{emailEnabled:false}}}})).rejects.toThrow("Unsupported field");
    const inbox=await call(owner,"source_get_inbox") as {version:string};
    expect(JSON.stringify(inbox)).not.toContain("fixture-private");
    await call(owner,"source_update_inbox",{expected_version:inbox.version,settings:{newsletter_config:{inbound_email_domain:"example.com"}}});
    expect(await stored(owner)).toEqual({recaps:{sample:{enabled:true,customPrompt:"sample"}},
      newsletter_config:{inbound_email_domain:"example.com",resend_api_key:"fixture-private"}});
  });
  it("validates canonical watchlist display-only patches before the first saved list",async()=>{
    const owner="fixture-display";
    await seed(owner);
    const {version}=await call(owner,"recap_get_watchlist") as {version:string};
    await call(owner,"recap_update_watchlist",{expected_version:version,settings:{market_watchlist:{showMinMax:false,timeframe:"5y"}}});
    expect(await stored(owner)).toEqual({market_watchlist:{showMinMax:false,timeframe:"5y"}});
  });
  it("ignores retired profile writes but keeps their existing values and the prompt override",async()=>{
    const owner="fixture-retired";
    await seed(owner,{last_seen_digest_id:"old",model_preferences:{recap_signal_filter:"old"}});
    const request=new Request("https://internal.invalid/preferences",{method:"PATCH",body:JSON.stringify({
      last_seen_digest_id:"new",model_preferences:{recap_signal_filter:"new"},custom_prompts:{recap_signal_filter:"prompt"}})});
    expect((await withInternalUserRequest(owner,request,async()=>authRoutes.fetch(request))).status).toBe(200);
    expect(await stored(owner)).toEqual({last_seen_digest_id:"old",model_preferences:{recap_signal_filter:"old"},custom_prompts:{recap_signal_filter:"prompt"}});
  });
});
