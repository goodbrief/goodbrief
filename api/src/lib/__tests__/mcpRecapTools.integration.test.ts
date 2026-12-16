import { TtsInputBudgetError } from "../ttsAudio.js";
import { speechNormalizer } from "../../recapAudio/speech.js";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { createEdition } from "../../recapModules/index.js";
import { hashOpaque } from "../mcpAuth.js";
import { mcpRoutes } from "../../routes/mcp.js";

const state = vi.hoisted(() => ({ db: null as Pool, generate: vi.fn(), episode:vi.fn() }));
vi.mock("../tts.js",()=>({generateEpisode:state.episode}));
vi.mock("../db.js", () => ({
  getPool: () => state.db,
  query: (sql: string, params: unknown[]) => state.db.query(sql, params),
  queryOne: async (sql: string, params: unknown[]) => (await state.db.query(sql, params)).rows[0] ?? null,
  queryRows: async (sql: string, params: unknown[]) => (await state.db.query(sql, params)).rows,
}));
vi.mock("../firebase.js", () => ({ getAuth: () => ({ getUser: async () => ({ disabled: false, emailVerified: true }) }) }));
vi.mock("../llm.js", async load => ({ ...await load<typeof import("../llm.js")>(), callLLM: state.generate }));

const database = process.env.MCP_TEST_DATABASE_URL;
describe.skipIf(!database)("recap configuration through authenticated MCP calls", () => {
  const access = randomUUID();
  const settingsOnlyAccess = randomUUID();
  const prose = { key: "sample", title: "Sample", kind: "prose", renderer: "prose_block", always_include: true };
  async function result(name: string, args = {}, token = access) {
    const res = await mcpRoutes.request("/mcp", {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    expect(res.status).toBe(200);
    return (await res.json()).result;
  }
  async function call(name: string, args = {}, token = access) {
    const response = await result(name, args, token);
    expect(response.isError, response.content[0].text).toBeUndefined();
    return response.structuredContent;
  }

  useBaselineDatabase(database, pool => { state.db = pool; });
  beforeAll(async () => {
    await state.db.query(`INSERT INTO profiles(user_id,approved,preferences) VALUES
      ('fixture-owner',true,'{"recap_output_language":"en"}'),('fixture-other',true,'{}');
      INSERT INTO mcp_user_settings(user_id,enabled) VALUES ('fixture-owner',true);
      INSERT INTO mcp_oauth_clients(client_id,client_name,redirect_uris) VALUES ('fixture-client','Fixture','[]');
      INSERT INTO feeds(user_id,title,feed_type,url) VALUES ('fixture-owner','Sample','rss','https://example.test/feed');
      INSERT INTO articles(user_id,feed_id,title,url,published_at,created_at,excerpt)
        SELECT user_id,id,'Sample item','https://example.test/item',now()-interval '1 hour',now()-interval '1 hour','Sample' FROM feeds;`);
    await state.db.query(`INSERT INTO mcp_oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,scope,write_permissions,access_expires_at,refresh_expires_at)
      VALUES
        ('fixture-owner','fixture-client',$1,$2,'settings:read articles:read recaps:read',ARRAY['settings','ai_actions'],now()+interval '1 hour',now()+interval '1 day'),
        ('fixture-owner','fixture-client',$3,$4,'settings:read articles:read recaps:read',ARRAY['settings'],now()+interval '1 hour',now()+interval '1 day')`,
      [hashOpaque(access), hashOpaque(randomUUID()), hashOpaque(settingsOnlyAccess), hashOpaque(randomUUID())]);
  });

  beforeEach(async()=>{await state.db.query("TRUNCATE mcp_usage");}); // Independent call windows in the disposable fixture.
  it("edits, previews a draft with real matches, and rolls back with the authenticated client recorded", async () => {
    const { settings } = await call("get_user_settings");
    expect(settings.recap_output_language).toBe("en");
    const edition = { key: "sample", label: "Sample", enabled: false };
    const { id: edition_id } = await call("create_recap_edition", edition);
    expect((await call("list_recap_editions")).editions).toContainEqual(expect.objectContaining({ id: edition_id }));
    const { version } = await call("get_recap_edition", { edition_id: "sample" });
    await call("update_recap_edition", { edition_id, expected_version: version, deduplicate: false });
    const { id: module_id } = await call("create_recap_module", { edition_id, ...prose });
    const widget = { key: "sample_weather", title: "Weather", kind: "data_widget", renderer: "weather",
      placement: "header", always_include: true, widget_config: { locations: [], forecastDays: 2 } };
    const { id: widgetId } = await call("create_recap_module", { edition_id, ...widget });
    await call("recap_bind_module_inputs", { module_id, inputs: { sources: { feed_types: ["rss"] }, claim: "shared" } });
    await call("set_recap_module_prompt", { module_id, prompt_snippet: "Saved wording." });
    const ordered = await call("reorder_recap_modules", { edition_id, ordered_ids: [widgetId, module_id] });
    expect(ordered.modules.map(m => m.id)).toEqual([widgetId, module_id]);
    const revisions = () => call("list_recap_revisions", { edition_id });
    const saved = await revisions();
    expect(saved.revisions.every(r => r.actor === "mcp:fixture-client")).toBe(true);
    const preview = await call("preview_recap_edition", { edition_id, draft: { edition, modules: [{ ...prose, prompt_snippet: "Draft wording." }, widget] } });
    expect(preview.system_prompt).toContain("Draft wording.");
    expect(preview.prompt_diff_vs_saved).toContain("Saved wording.");
    expect(preview.user_message_preview).toContain("Sample item");
    expect(preview.modules).toContainEqual({ key: "sample", matched_count: 1, sample_titles: ["Sample item"] });
    expect(preview.rendered_widgets).toContainEqual({
      key: widget.key, renderer: "weather", config: { ...widget.widget_config, selection: "explicit" }, placement: "header",
    });
    expect(await revisions()).toEqual(saved);
    expect((await call("get_recap_module", { module_id })).prompt_snippet).toBe("Saved wording.");
    expect(state.generate).not.toHaveBeenCalled();
    expect((await state.db.query("SELECT count(*)::int AS n FROM digests")).rows[0].n).toBe(0);
    const removal = await call("delete_recap_edition", { edition_id });
    const undo = await call("recap_rollback_revision", { revision_id: removal.id });
    expect(undo.actor).toBe("mcp:fixture-client");
    expect((await call("list_recap_modules", { edition_id })).modules.map(m => m.id)).toEqual([widgetId, module_id]);
  });

  it("uses the catalog, edits image and widget fields, and restores a removed module", async () => {
    expect((await call("list_recap_module_types")).types.map(t => t.kind)).toEqual(["prose", "images", "data_widget", "custom"]);
    const { id: edition_id } = await call("create_recap_edition", { key: "visuals", label: "Visuals" });
    const selector = { from: ["content_images"], max_per_item: 2, max_total: 4, dedupe: "url", mode: "gallery" };
    const { id: module_id } = await call("create_recap_module", {
      edition_id, key: "sample_gallery", title: "Gallery", kind: "images", renderer: "image_gallery", image_selector: selector,
    });
    expect((await call("set_recap_module_enabled", { module_id, enabled: false })).enabled).toBe(false);
    const image_selector = { ...selector, filter: { field: "width", op: "gte", value: 320 } };
    expect((await call("set_recap_module_image_selector", { module_id, image_selector })).image_selector).toEqual(image_selector);
    const revision = await call("delete_recap_module", { module_id });
    await call("rollback_recap_revision", { revision_id: revision.id });
    expect((await call("get_recap_module", { module_id })).image_selector).toEqual(image_selector);
    const markets = await call("create_recap_module", {
      edition_id, key: "markets", title: "Markets", kind: "data_widget", renderer: "markets", widget_config: { tickers: [] },
    });
    const widget_config = { tickers: [{ symbol: "SAMP", label: "Sample" }], timeframe: "1w" };
    const updated = await call("recap_update_module", { module_id: markets.id, expected_version: markets.version, widget_config });
    expect(updated.widget_config).toEqual({ ...widget_config, selection: "explicit" });
    expect(updated.version).toBe(markets.version + 1);
  });

  it("allows non-AI recap writes with settings alone while refusing AI-affecting fields without ai_actions", async () => {
    const created = await call("create_recap_edition", { key: "settings_only", label: "Settings only" }, settingsOnlyAccess);
    const updated = await call("update_recap_edition", {
      edition_id: created.id, expected_version: created.version, label: "Renamed", deduplicate: true,
    }, settingsOnlyAccess);
    expect(updated.label).toBe("Renamed");
    expect(updated.deduplicate).toBe(true);
    const mod = await call("create_recap_module", { edition_id: created.id, ...prose }, settingsOnlyAccess);
    const revisions = await call("list_recap_revisions", { edition_id: created.id }, settingsOnlyAccess);
    for (const [name, args] of [
      ["create_recap_edition", { key: "blocked", label: "Blocked", enabled: false }],
      ["update_recap_edition", { edition_id: created.id, expected_version: updated.version, model: "gemini-2.5-flash" }],
      ["set_recap_module_prompt", { module_id: mod.id, prompt_snippet: "Focus on policy." }],
      ["update_recap_module", { module_id: mod.id, expected_version: mod.version, prompt_snippet: null }],
      ["rollback_recap_revision", { revision_id: revisions.revisions[0].id }],
    ] as const) {
      const denied = await result(name, args, settingsOnlyAccess);
      expect(denied.isError, name).toBe(true);
      expect(denied.content[0].text, name).toBe("Missing write permission: ai_actions");
    }
  });

  it("requires a format through MCP and surfaces a refused turn without storage or private text",async()=>{
    const recap_id=randomUUID();
    await state.db.query("INSERT INTO digests(id,user_id,content,period_start,period_end) VALUES($1,'fixture-owner','Example.',now(),now())",[recap_id]);
    for(const args of [{recap_id},{recap_id,kind:"other"},{recap_id,kind:"read_aloud",user_id:"fixture-other"}]){
      expect((await result("generate_recap_audio",args)).isError).toBe(true);
    }
    expect(state.episode).not.toHaveBeenCalled();
    const args={recap_id,kind:"read_aloud"};
    state.episode.mockRejectedValueOnce(new TtsInputBudgetError("turn 4 failed verification (inconclusive)."));
    expect((await result("generate_recap_audio",args)).content[0].text).toContain("turn 4");
    const saved=(await call("list_recaps")).recaps.find(r=>r.id===recap_id);
    expect(saved.recordings[0].failure).toContain("turn 4");
    expect(saved.recordings[0]).not.toHaveProperty("audio_url");
    state.episode.mockResolvedValueOnce({audioUrl:"private.wav",durationSeconds:60,fileSize:900});
    expect(await call("generate_recap_audio",args)).toMatchObject({kind:"read_aloud",ready:true});
    expect(await call("generate_recap_audio",args)).toMatchObject({already_existed:true});
    expect(state.episode).toHaveBeenCalledTimes(2);
  });

  it("versions formats and both pronunciation layers with closed, AI-gated writes and no hardcoded defaults", async () => {
    const edition = await call("create_recap_edition", {
      key: "topic_panel",
      label: "Topic panel",
      schedule: { hour: 9, days: [5] },
    });
    const { audio, id: edition_id, version: expected_version } = edition;
    const discussion = audio.formats[1];
    expect(discussion).toEqual({
      kind: "discussion",
      enabled: false,
      prompt: "",
      hosts: [],
      section_order: [],
      coverage_target: 100,
    });

    const configuredDiscussion = {
      kind: "discussion",
      enabled: true,
      prompt: "Ask short follow-up questions.",
      hosts: [
        { name: "Mara", role: "Lead the discussion", voice: "VoiceA" },
        { name: "Devon", role: "Explain the numbers", voice: "VoiceB" },
        { name: "Tessa", role: "Compare caveats", voice: "VoiceC" },
      ],
      section_order: ["Highlights", "Notes"],
      coverage_target: 70,
    };
    const nextAudio = {
      formats: [audio.formats[0], configuredDiscussion],
      pronunciations: [{ token: "Test42", spoken: "Test forty two", category: "term" }],
    };
    const args = { edition_id, expected_version, audio: nextAudio };
    expect((await result("update_recap_edition", args, settingsOnlyAccess)).isError).toBe(true);
    for (const patch of [
      { coverage_target: 101 },
      { prompt: " " },
      { hosts: configuredDiscussion.hosts.slice(0, 1) },
      { hosts: configuredDiscussion.hosts.map((h) => ({ ...h, name: "Same" })) },
      { hosts: configuredDiscussion.hosts.map((h) => ({ ...h, voice: "" })) },
      { enabled: "true" },
      { key: "unexpected" },
    ]) {
      const bad = await result("update_recap_edition", {
        ...args,
        audio: { ...nextAudio, formats: [nextAudio.formats[0], { ...configuredDiscussion, ...patch }] },
      });
      expect(bad.structuredContent.code).toBe("validation");
    }
    expect((await call("recap_update_edition", args)).audio).toEqual(nextAudio);
    expect((await result("update_recap_edition", args)).structuredContent.code).toBe("conflict");

    const saved = await call("get_recap_dictionary");
    expect(saved.entries).toHaveLength(68);
    expect(saved.entries.some((e: { token: string; category: string }) => e.token === "€" && e.category === "currency")).toBe(true);
    expect(speechNormalizer(saved.entries)("The CEO of an AI startup in the US led an IPO.")).toBe(
      "The C E O of an A I startup in the U S led an I P O.",
    );

    // Emptying the dictionary refuses currency normalization; re-inserting through MCP restores it.
    const emptied = await call("update_recap_dictionary", { expected_version: saved.version, entries: [] });
    expect(emptied.entries).toEqual([]);
    expect(() => speechNormalizer(emptied.entries)("€25 million")).toThrow(/pronunciation/);

    const update = {
      expected_version: emptied.version,
      entries: [
        ...saved.entries,
        { token: "Test42", spoken: "Test four two", category: "term" },
        { token: "@studio_4", spoken: "Studio Four", category: "handle" },
      ],
    };
    expect((await result("update_recap_dictionary", update, settingsOnlyAccess)).isError).toBe(true);
    for (const entry of [
      { token: "Test42", spoken: "again", category: "term" },
      { token: "other", spoken: "$30", category: "term" },
      { token: "studio_4", spoken: "Studio Four", category: "handle" },
      { token: "other", spoken: "safe", category: "unknown" },
      { token: "other", spoken: "safe", category: "term", owner: "other" },
    ]) {
      expect(
        (await result("update_recap_dictionary", { ...update, entries: [...update.entries, entry] })).structuredContent
          .code,
      ).toBe("validation");
    }
    const updated = await call("recap_update_dictionary", update);
    expect(updated.version).toBe(emptied.version + 1);
    expect(speechNormalizer(updated.entries)("€25 million from @studio_4")).toBe(
      "twenty five million euros from Studio Four",
    );
    expect((await result("update_recap_dictionary", update)).structuredContent.code).toBe("conflict");

    const rev = (await call("list_recap_revisions")).revisions.find(
      (r: { action: string }) => r.action === "dictionary",
    );
    await call("rollback_recap_revision", { revision_id: rev.id });
    expect(await call("recap_get_dictionary")).toEqual({ entries: [], version: updated.version + 1 });
  });

  it("returns HTTP-equivalent validation, not_found, conflict and capacity codes through JSON-RPC", async () => {
    const { id: edition_id } = await call("create_recap_edition", { key: "errors", label: "Errors" });
    const foreign = await createEdition("fixture-other", { key: "other", label: "Other" }, "ui");
    const feed = await state.db.query("INSERT INTO feeds(user_id,title,url,feed_type) VALUES ('fixture-other','Other','https://example.test/other','rss') RETURNING id");
    const cases: [string, object, string][] = [
      ["get_recap_edition", { edition_id: foreign.id }, "not_found"],
      ["update_recap_edition", { edition_id, expected_version: 2, label: "Stale" }, "conflict"],
      ["create_recap_module", { edition_id, ...prose, inputs: { sources: { feed_ids: [feed.rows[0].id] } } }, "validation"],
      ["preview_recap_edition", { edition_id, draft: { edition: { key: "draft", label: "Draft" }, modules: Array(41).fill(prose) } }, "limit"],
    ];
    for (const [name, args, code] of cases) {
      const response = await result(name, args);
      expect(response.isError).toBe(true);
      expect(response.structuredContent).toEqual({ code, error: response.content[0].text });
    }
  });
});
