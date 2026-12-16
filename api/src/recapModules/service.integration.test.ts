import { defaultAudio } from "../recapAudio/config.js";
import { speechNormalizer } from "../recapAudio/speech.js";
import type { Pool } from "pg";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_PROMPTS } from "../lib/prompts.js";
import { useBaselineDatabase } from "../test/baselineDatabase.js";
const db=vi.hoisted(()=>({pool:null as Pool|null}));
vi.mock("../lib/db.js",async importOriginal=>({...await importOriginal<typeof import("../lib/db.js")>(),getPool:()=>db.pool}));
import { defaultEditions } from "./defaults.js";
import * as svc from "./service.js";
import { editionInput, moduleInput } from "./store.js";
import { validateModule, validatePronunciations } from "./validate.js";

const owner="fixture-owner",other="fixture-other";
const prose={key:"sample",title:"Sample",kind:"prose",renderer:"prose_block"} as const;
const expectedDefaultModules=(prompt:string)=>[
  {
    key:"main",title:"Main",emoji:null,kind:"prose",renderer:"prose_sections",enabled:true,position:0,placement:"body",
    inputs:{sources:{},record_types:["article"],claim:"shared",require_summary:false},
    prompt_snippet:prompt,always_include:false,image_selector:null,widget_config:null,custom_ref:null,
  },
  {
    key:"youtube",title:"YouTube Episodes",emoji:"🎬",kind:"prose",renderer:"prose_block",enabled:true,position:1,placement:"after_body",
    inputs:{sources:{feed_types:["youtube"]},claim:"shared"},
    prompt_snippet:null,always_include:false,image_selector:null,widget_config:null,custom_ref:null,
  },
  {
    key:"podcasts",title:"Podcast Episodes",emoji:"🎙️",kind:"prose",renderer:"prose_block",enabled:true,position:2,placement:"after_body",
    inputs:{sources:{feed_types:["podcast"]},claim:"shared"},
    prompt_snippet:null,always_include:false,image_selector:null,widget_config:null,custom_ref:null,
  },
  {
    key:"predictions",title:"Prediction Markets",emoji:"📊",kind:"prose",renderer:"prose_block",enabled:true,position:3,placement:"after_body",
    inputs:{sources:{feed_types:["polymarket"]},claim:"shared"},
    prompt_snippet:null,always_include:false,image_selector:null,widget_config:null,custom_ref:null,
  },
  {
    key:"cited_images",title:"Cited images",emoji:null,kind:"images",renderer:"image_gallery",enabled:true,position:4,placement:"body",
    inputs:{sources:{},claim:"shared",record_types:["article"],require_summary:false},
    prompt_snippet:null,always_include:false,
    image_selector:{from:["article_image","content_images"],mode:"gallery",max_per_item:4,max_total:48,dedupe:"url",
      filter:{field:"url",op:"contains",value:"/api/storage/cached-image/"}},
    widget_config:null,custom_ref:null,
  },
];
const expectedDefaultSnapshot={
  evening:{
    edition:{audio:defaultAudio(),key:"evening",label:"Evening recap",enabled:true,schedule:{hour:17,days:[]},email_enabled:false,period_mode:"default",deduplicate:false,model:null},
    modules:expectedDefaultModules(DEFAULT_PROMPTS.evening),
  },
  morning:{
    edition:{audio:defaultAudio(),key:"morning",label:"Morning briefing",enabled:true,schedule:{hour:7,days:[]},email_enabled:false,period_mode:"default",deduplicate:false,model:null},
    modules:expectedDefaultModules(DEFAULT_PROMPTS.morning),
  },
};
describe("configuration limits",()=>{
  it("builds the default morning and evening edition plans",()=>{
    expect(defaultEditions()).toEqual([expectedDefaultSnapshot.morning,expectedDefaultSnapshot.evening]);
  });
  it("rejects oversized snippets and unknown properties",()=>{
    expect(()=>validateModule({...prose,prompt_snippet:"a".repeat(20001)})).toThrow();
    expect(()=>validateModule({...prose,user_id:other})).toThrow();
  });
  it("rejects excess inputs and incompatible renderers",()=>{
    expect(()=>validateModule({...prose,inputs:{sources:{feed_ids:Array(501).fill("sample")}}})).toThrow();
    expect(()=>validateModule({...prose,renderer:"markets"})).toThrow();
  });
});
describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("owner-bound recap service",()=>{
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL,pool=>{db.pool=pool;});
  beforeAll(async()=>{await db.pool.query("INSERT INTO profiles(user_id) VALUES($1),($2)",[owner,other]);});
  it("provisions default morning and evening editions for a new account",async()=>{
    const fresh="fixture-fresh";
    await db.pool.query("INSERT INTO profiles(user_id,preferences) VALUES ($1,'{}')",[fresh]);
    const editions=await svc.listEditions(fresh);
    expect(editions.map(e=>e.key)).toEqual(["evening","morning"]);
    for(const edition of editions){
      const modules=await svc.listModules(fresh,edition.id);
      const expected=expectedDefaultSnapshot[edition.key as keyof typeof expectedDefaultSnapshot];
      expect(editionInput(edition)).toEqual(expected.edition);
      expect(modules.map(moduleInput)).toEqual(expected.modules);
    }
  });
  it("leaves existing editions untouched including customized prompts, added modules and deleted editions",async()=>{
    const existing="fixture-existing";
    await db.pool.query("INSERT INTO profiles(user_id,preferences) VALUES ($1,'{}')",[existing]);
    const initial=await svc.listEditions(existing);
    const morning=initial.find(e=>e.key==="morning")!;
    const evening=initial.find(e=>e.key==="evening")!;
    const [main]=await svc.listModules(existing,morning.id);
    await svc.setPromptSnippet(existing,main.id,"Custom saved editorial prompt.","ui");
    const extra=await svc.createModule(existing,morning.id,prose,"ui");
    await svc.deleteEdition(existing,evening.id,"ui");
    const revisionsBefore=(await db.pool.query("SELECT count(*)::int AS n FROM recap_module_revisions WHERE user_id=$1",[existing])).rows[0].n;
    const listedAgain=await svc.listEditions(existing);
    const listedThird=await svc.listEditions(existing);
    expect(listedAgain.map(e=>e.key)).toEqual(["morning"]);
    expect(listedThird).toEqual(listedAgain);
    const modulesAfter=await svc.listModules(existing,morning.id);
    expect(modulesAfter.find(m=>m.key==="main")?.prompt_snippet).toBe("Custom saved editorial prompt.");
    expect(modulesAfter.some(m=>m.id===extra.id)).toBe(true);
    const revisionsAfter=(await db.pool.query("SELECT count(*)::int AS n FROM recap_module_revisions WHERE user_id=$1",[existing])).rows[0].n;
    expect(revisionsAfter).toBe(revisionsBefore);

    const customOnly="fixture-custom-only";
    await db.pool.query("INSERT INTO profiles(user_id,preferences) VALUES ($1,'{}')",[customOnly]);
    await db.pool.query("INSERT INTO recap_editions(user_id,key,label,enabled,email_enabled,deduplicate,period_mode) VALUES ($1,'weekly','Weekly',true,false,false,'default')",[customOnly]);
    expect((await svc.listEditions(customOnly)).map(e=>e.key)).toEqual(["weekly"]);
  });
  it("does not create duplicates under concurrent or repeated listEditions calls",async()=>{
    const concurrent="fixture-concurrent";
    await db.pool.query("INSERT INTO profiles(user_id,preferences) VALUES ($1,'{}')",[concurrent]);
    const calls=await Promise.all([svc.listEditions(concurrent),svc.listEditions(concurrent),svc.listEditions(concurrent)]);
    const again=await svc.listEditions(concurrent);
    for(const editions of [...calls,again]){
      expect(editions.map(e=>e.key)).toEqual(["evening","morning"]);
      expect(editions.map(e=>e.id)).toEqual(again.map(e=>e.id));
    }
    const editionCount=(await db.pool.query("SELECT count(*)::int AS n FROM recap_editions WHERE user_id=$1",[concurrent])).rows[0].n;
    const moduleCount=(await db.pool.query("SELECT count(*)::int AS n FROM recap_modules WHERE user_id=$1",[concurrent])).rows[0].n;
    const revisionCount=(await db.pool.query("SELECT count(*)::int AS n FROM recap_module_revisions WHERE user_id=$1",[concurrent])).rows[0].n;
    expect(editionCount).toBe(2);
    expect(moduleCount).toBe(10);
    expect(revisionCount).toBe(12);
  });
  it("rejects foreign feed bindings, cross-owner reads and a stale edit",async()=>{
    const ed=await svc.createEdition(owner,{key:"owner",label:"Sample"},"ui");
    const mod=await svc.createModule(owner,ed.id,prose,"ui");
    const feed=await db.pool.query("INSERT INTO feeds(user_id,title,url,feed_type) VALUES ($1,'Sample','https://example.test/feed','rss') RETURNING id",[other]);
    await expect(svc.bindInputs(owner,mod.id,{sources:{feed_ids:[feed.rows[0].id]},claim:"shared"},"ui")).rejects.toMatchObject({code:"validation"});
    await expect(svc.getModule(other,mod.id)).rejects.toMatchObject({code:"not_found"});
    await svc.updateModule(owner,mod.id,{title:"Changed"},mod.version,"ui");
    await expect(svc.updateModule(owner,mod.id,{title:"Stale"},mod.version,"ui")).rejects.toMatchObject({code:"conflict"});
  });
  it("reorders atomically, audits actor and rolls back order and content",async()=>{
    const ed=await svc.createEdition(owner,{key:"order",label:"Order"},"ui");
    const first=await svc.createModule(owner,ed.id,prose,"ui");
    const second=await svc.createModule(owner,ed.id,{...prose,key:"second"},"ui");
    await expect(svc.reorderModules(owner,ed.id,[second.id,second.id],"ui")).rejects.toMatchObject({code:"validation"});
    await svc.reorderModules(owner,ed.id,[second.id,first.id],"mcp:fixture");
    const [rev]=(await svc.listRevisions(owner,{editionId:ed.id})).revisions;
    expect(rev.actor).toBe("mcp:fixture");
    expect((await svc.listModules(owner,ed.id)).map(m=>m.id)).toEqual([second.id,first.id]);
    await svc.rollback(owner,rev.id,"rollback");
    expect((await svc.listModules(owner,ed.id)).map(m=>m.id)).toEqual([first.id,second.id]);
    await svc.setPromptSnippet(owner,first.id,"A revision","ui");
    const [edit]=(await svc.listRevisions(owner,{moduleId:first.id})).revisions;
    await svc.rollback(owner,edit.id,"mcp:fixture");
    expect((await svc.getModule(owner,first.id)).prompt_snippet).toBeNull();
    const deletion=await svc.deleteEdition(owner,ed.id,"ui");
    await svc.rollback(owner,deletion.id,"rollback");
    expect(await svc.listModules(owner,ed.id)).toHaveLength(2);
  });
  it("never enables discussion from an edition key, label or single-day schedule", async () => {
    for (const [key, label] of [
      ["venture_brief", "Venture brief"],
      ["discussion_panel", "Discussion panel"],
      ["friday_roundup", "Friday roundup"],
    ]) {
      const created = await svc.createEdition(
        owner,
        { key, label, schedule: { hour: 9, days: [5] } },
        "ui",
      );
      expect(created.audio?.formats[0]).toMatchObject({ kind: "read_aloud", enabled: true, prompt: "" });
      expect(created.audio?.formats[1]).toEqual({
        kind: "discussion",
        enabled: false,
        prompt: "",
        hosts: [],
        section_order: [],
        coverage_target: 100,
      });
    }
  });
  it("reads pronunciation rows strictly from the database, refuses currencies when empty, and isolates owner edits", async () => {
    const initial = await svc.getDictionary(owner);
    expect(initial.entries.some((e) => e.token === "$" && e.category === "currency")).toBe(true);
    expect(initial.entries.some((e) => e.token === "kWh" && e.category === "unit")).toBe(true);

    // Clearing owner dictionary removes access to currencies with no hardcoded fallback.
    const cleared = await svc.updateDictionary(owner, { expected_version: initial.version, entries: [] }, "ui");
    expect(cleared.entries).toEqual([]);
    expect(() => speechNormalizer(cleared.entries)("$25 million")).toThrow(/pronunciation/);

    // Another owner still inherits the global database rows unaffected.
    const otherDict = await svc.getDictionary(other);
    expect(otherDict.entries.length).toBe(initial.entries.length);
    expect(speechNormalizer(otherDict.entries)("$25 million")).toBe("twenty five million dollars");

    // Inserting dictionary rows through the Settings/MCP data path enables normalization.
    const added = await svc.updateDictionary(
      owner,
      {
        expected_version: cleared.version,
        entries: [
          { token: "$", spoken: "dollars", category: "currency" },
          { token: "kWh", spoken: "kilowatt hours", category: "unit" },
          { token: "Lab7", spoken: "Lab seven", category: "term" },
          { token: "@studio_4", spoken: "Studio Four", category: "handle" },
        ],
      },
      "ui",
    );
    const say = speechNormalizer((await svc.getDictionary(owner)).entries);
    expect(say("@studio_4 paid $25 for 10 kWh at Lab7.")).toBe(
      "Studio Four paid twenty five dollars for ten kilowatt hours at Lab seven.",
    );

    // Rollback restores the prior empty state cleanly.
    const [rev] = (await svc.listRevisions(owner, { dictionary: true })).revisions;
    await svc.rollback(owner, rev.id, "rollback");
    const restored = await svc.getDictionary(owner);
    expect(restored.entries).toEqual([]);
    expect(() => speechNormalizer(restored.entries)("$25")).toThrow(/pronunciation/);
    expect(added.version).toBe(initial.version + 2);
  });
  it("normalizes common acronyms and units from the public global seed alone and lets owner overrides win", async () => {
    const freshGlobal = "fixture-global-only";
    await db.pool.query("INSERT INTO profiles(user_id) VALUES ($1)", [freshGlobal]);
    const { entries, version } = await svc.getDictionary(freshGlobal);
    expect(entries).toHaveLength(68);
    expect(() => validatePronunciations(entries)).not.toThrow();

    const say = speechNormalizer(entries);
    expect(say("The CEO of an AI startup in the US led an IPO.")).toBe(
      "The C E O of an A I startup in the U S led an I P O.",
    );
    expect(say("Q1 ARR rose 25 bps for B2B SaaS R&D in the U.S., UK and EU.")).toBe(
      "first quarter A R R rose twenty five basis points for B to B sass R and D in the U S, U K and E U.",
    );
    expect(() => say("Unknown QQZ acronym.")).toThrow(/pronunciation/);

    // Owner overrides and suppressions take precedence over global rows without affecting other accounts.
    const customized = entries
      .filter((entry) => entry.token !== "IPO")
      .map((entry) => (entry.token === "AI" ? { ...entry, spoken: "artificial intelligence" } : entry));
    await svc.updateDictionary(freshGlobal, { expected_version: version, entries: customized }, "ui");
    const ownerSay = speechNormalizer((await svc.getDictionary(freshGlobal)).entries);
    expect(ownerSay("AI CEO in the US.")).toBe("artificial intelligence C E O in the U S.");
    expect(() => ownerSay("An IPO today.")).toThrow(/pronunciation/);

    const peerSay = speechNormalizer((await svc.getDictionary(other)).entries);
    expect(peerSay("The CEO of an AI startup in the US led an IPO.")).toBe(
      "The C E O of an A I startup in the U S led an I P O.",
    );
  });
});
