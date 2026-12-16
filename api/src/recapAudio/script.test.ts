import { describe, expect, it } from "vitest";
import type { AudioFormat } from "./config.js";
import { orderedSections, validateScript } from "./script.js";

describe("grounded panel", () => {
  const format: AudioFormat = {
    kind: "discussion",
    enabled: true,
    prompt: "Discuss each reported section with short factual turns.",
    section_order: ["Alpha", "Beta"],
    coverage_target: 75,
    hosts: [
      { name: "Host A", role: "Introduce each section and ask clarifying questions", voice: "VoiceA" },
      { name: "Host B", role: "Explain the reported figures and evidence", voice: "VoiceB" },
      { name: "Host C", role: "Summarize caveats and open questions", voice: "VoiceC" },
    ],
  };

  const sections = orderedSections(
    "## Gamma\n- Bluepond bought solar panels.\n## Beta\n- Northbay hired staff.\n## Alpha\n- Coast raised €25 million.",
    format.section_order,
  );
  const turns = format.hosts.map((host, i) => ({ speaker: host.name, section: i, text: sections[i].items[0] }));

  it("does not invent a sentence break at a soft wrap", () => {
    expect(orderedSections("## Recap\n- Bluepond raised\n  €25 billion in a U.S. deal.\n- Next item.", [])[0].items).toEqual(
      ["Bluepond raised €25 billion in a U.S. deal.", "Next item."],
    );
  });

  it("honors configured order, exact hosts and unmodified turns", () => {
    expect(sections.map((s) => s.heading)).toEqual(["Alpha.", "Beta.", "Gamma."]);
    expect(validateScript(turns, sections, format)).toEqual(turns);
    expect(orderedSections("## First\n- Report\n## Last\n- Notes", ["Last"])[0].heading).toBe("Last.");
  });

  it("can count items made entirely of short acronyms or figures toward coverage", () => {
    const compact = ["MIT", "$50B/6GW", "30% / 23%"].map(item => ({ heading: "", items: [item] }));
    const script = turns.map((turn, i) => ({ ...turn, text: `Reported ${compact[i].items[0]}.` }));
    expect(validateScript(script, compact, format)).toEqual(script);
    expect(() => validateScript(turns, compact, format)).toThrow("coverage");
  });

  it.each([0, 1])("reports too few turns for a panel given %i", (count) => {
    expect(() => validateScript(turns.slice(0, count), sections, format)).toThrow("returned too few turns");
  });

  it("names the absent configured speakers when one host takes every turn", () => {
    const singleHost = turns.map((turn) => ({ ...turn, speaker: turns[0].speaker }));
    const missing = format.hosts.slice(1).map(({ name }) => name).join(", ");
    expect(() => validateScript(singleHost, sections, format)).toThrow(`missing configured speakers: ${missing}.`);
  });

  it.each([
    { speaker: "Other" },
    { speaker: turns[1].speaker },
    { section: 2 },
    { text: "Unrelated questions?" },
    { text: "Coast raised €25 million and" },
  ])("rejects a bad turn", (patch) => {
    expect(() => validateScript([{ ...turns[0], ...patch }, ...turns.slice(1)], sections, format)).toThrow();
  });

  it("counts matched items within a long section, not just section labels", () => {
    const expanded = sections.map((s) => ({ ...s, items: [...s.items, "A separate technology report."] }));
    expect(() => validateScript(turns, expanded, format)).toThrow("coverage");
    expect(validateScript(turns, expanded, { ...format, coverage_target: 50 })).toHaveLength(3);
  });
});
