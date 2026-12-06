import { describe, expect, it } from "vitest";
import { canonicalSettings, settingsDestination, sourceKinds } from "./settingsNavigation";

const cases = [
  ["settings","settings","", ""], ["ai","models","features",""],
  ["ai&aiTab=recaps","recaps","editions",""], ["ai&aiTab=audio","recaps","editions","#audio"],
  ["ai&aiTab=schedules","recaps","editions","#schedules"], ["ai&aiTab=prompts","models","prompts",""],
  ["ai&aiTab=usage","models","budgets",""], ["ai&aiTab=keys","connections","provider-keys",""],
  ["profile","account","profile",""], ["appearance","reading","appearance",""],
  ["navigation","reading","navigation",""], ["tags","reading","tags",""], ["integrations","sources","integrations",""],
  ["import-feeds","sources","import",""], ["newsletter","sources","newsletter-inbox",""], ["mcp","connections","assistants",""],
  ["source-health","sources","health",""], ["stories","sources","monitoring",""], ["admin","admin","health",""],
  ["recap-sections","recaps","sections",""],
  ...Object.keys(sourceKinds).map(kind => [kind,"sources","manage",""]),
];
const anchors = [
  ["ai","#recap-output-language","recaps","editions"], ["ai","#recap-deduplicate-sample","recaps","editions"],
  ["ai","#recap-speech-title","recaps","editions","#audio"], ["ai","#tts-voice","recaps","editions","#audio"],
  ["ai","#personal-audio-feed-url","recaps","editions","#audio"],
  ["ai","#firecrawl-key-settings","connections","provider-keys"], ["ai","#brightdata-key-settings","connections","provider-keys"],
  ["ai","#openrouter-fallback-models","models","fallbacks"], ["ai","#podcast-stt-settings","sources","processing","#podcast-stt"],
  ["ai","#podcast-stt-model","sources","processing","#podcast-stt"], ["profile","#profile-time-zone","account","profile"],
  ["profile","#delete-account-email","account","security"], ["source-health","#health-period","sources","health"],
  ["source-health","#health-settings","sources","health"],
];

describe("Settings bookmark compatibility", () => {
  it.each(cases)("maps %s to %s/%s and retains the reader selection", (old,panel,sub,hash) => {
    const target = canonicalSettings("?story=sample&storyTab=metrics&metric=sample-metric&feed=sample-source&panel="+old, "");
    const p = new URLSearchParams(target.search);
    expect([p.get("panel"),p.get("sub") ?? "",target.hash]).toEqual([panel,sub,hash]);
    expect([p.get("feed"),p.get("story")]).toEqual(["sample-source","sample"]);
    expect(p.has("aiTab")).toBe(false);
    expect(p.get("storyTab")).toBe("metrics");
    expect(p.get("metric")).toBe("sample-metric");
    if (old in sourceKinds) expect(p.get("kind")).toBe(old);
    expect(canonicalSettings(target.search,target.hash)).toEqual(target);
  });
  it.each(anchors)("resolves %s%s before its default tab", (old,hash,panel,sub,newHash) => {
    const target=canonicalSettings("?panel="+old+(old==="ai" ? "&aiTab=usage" : ""),hash);
    const p=new URLSearchParams(target.search);
    expect([p.get("panel"),p.get("sub"),target.hash]).toEqual([panel,sub,newHash || hash]);
    if (newHash) expect(p.get("control")).toBe(hash.slice(1));
  });
  it.each(["policies", "extraction", "schedules", "monitoring-charts"])("uses the Sources default for the retired %s tab", sub => {
    const target = canonicalSettings(`?panel=sources&sub=${sub}&feed=sample-source`, "");
    const params = new URLSearchParams(target.search);
    expect([params.get("panel"), params.get("sub"), params.get("feed"), target.hash]).toEqual(["sources", "manage", "sample-source", ""]);
  });
  it.each(["weather","watchlist"])("links the sidebar %s editor with its own anchor", id => {
    const target=settingsDestination("?panel=ai&aiTab=keys&article=sample","recaps","sections","#"+id);
    expect(canonicalSettings(target.search,target.hash)).toEqual(target);
    expect(target.search).toContain("article=sample");
    expect(target.hash).toBe("#"+id);
  });
});
