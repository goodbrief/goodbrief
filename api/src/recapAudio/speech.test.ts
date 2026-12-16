import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { checkTranscript, speechNormalizer } from "./speech.js";
import type { AudioFormat, Pronunciation } from "./config.js";
import { validatePronunciations } from "../recapModules/validate.js";
import { renderVerified } from "./render.js";
import { orderedSections, validateScript } from "./script.js";

function parseGlobalSeedRows(sql: string): Pronunciation[] {
  const rows: Pronunciation[] = [];
  for (const match of sql.matchAll(/\(NULL,\s*'([^']+)',\s*'([^']+)',\s*'(currency|unit|term|handle)'\)/g)) {
    rows.push({ token: match[1], spoken: match[2], category: match[3] as Pronunciation["category"] });
  }
  return rows;
}

const fixtureDictionary: Pronunciation[] = [
  { token: "$", spoken: "dollars", category: "currency" },
  { token: "US$", spoken: "U S dollars", category: "currency" },
  { token: "€", spoken: "euros", category: "currency" },
  { token: "£", spoken: "pounds", category: "currency" },
  { token: "AUD", spoken: "Australian dollars", category: "currency" },
  { token: "GBP", spoken: "pounds", category: "currency" },
  { token: "CHF", spoken: "Swiss francs", category: "currency" },
  { token: "GW", spoken: "gigawatts", category: "unit" },
  { token: "GWh", spoken: "gigawatt hours", category: "unit" },
  { token: "MWp", spoken: "megawatts peak", category: "unit" },
  { token: "A/B", spoken: "A and B", category: "term" },
  { token: "A–B", spoken: "A to B", category: "term" },
  { token: "Lab7", spoken: "Lab seven", category: "term" },
  { token: "M4X", spoken: "M four X", category: "term" },
  { token: "Q1", spoken: "first quarter", category: "term" },
  { token: "R&D", spoken: "R and D", category: "term" },
  { token: "U.S.", spoken: "U S", category: "term" },
  { token: "10-Q", spoken: "ten Q", category: "term" },
  { token: "@studio_4", spoken: "Studio Four", category: "handle" },
];

const say = speechNormalizer(fixtureDictionary);

describe("spoken facts", () => {
  it.each([
    ["Funding / M&A and growth/retention", "Funding slash M and A and growth slash retention"],
    ["RM-1, GLP-1 and AI-2", "R M one, G L P one and A I two"],
    ["early-2027, mid-2027, end-2027", "early two thousand twenty seven, mid two thousand twenty seven, end two thousand twenty seven"],
    ["v1.9.0 and v2.10", "version one point nine point zero and version two point ten"],
    ["9/4 at 13:51 and 09:05", "nine slash four at thirteen fifty one and nine oh five"],
    ["YC DAU MAU ARR MRR SAFE GPU CPU COO", "Y C D A U M A U A R R M R R safe G P U C P U C O O"],
    ["CEO CTO CFO AI API B2B SaaS", "C E O C T O C F O A I A P I B to B sass"],
  ])("speaks common notation without a dictionary and verifies %s", (raw, spoken) => {
    const normalize = speechNormalizer();
    expect(normalize(raw)).toBe(spoken);
    expect(normalize.sourceFacts(raw)).toEqual(normalize.facts(spoken));
    expect(checkTranscript(spoken, raw, normalize)).toBe("pass");
  });

  it("gives dictionary terms and edition overrides priority over built-ins", () => {
    const custom = speechNormalizer(
      [{ token: "YC", spoken: "why see", category: "term" }, { token: "AI", spoken: "ay eye", category: "term" }],
      [{ token: "AI", spoken: "artificial intelligence", category: "term" }],
    );
    expect(custom("YC and AI")).toBe("why see and artificial intelligence");
  });

  it("keeps sourced quantities intact beside unspoken identifiers and symbols", () => {
    const amounts = "more than €25.5m, with 12 GWh and +3%";
    expect(say.sourceFacts("QQZ X-12 @other_4 # " + amounts)).toEqual(say.facts(say(amounts)));
    expect(say.sourceFacts("9/4 at 09:05")).toEqual(["nine slash four", "nine oh five"]);
    expect(() => say.sourceFacts("¥25")).toThrow(/pronunciation/);
  });

  it("refuses currencies, units, acronyms and digit handles when the dictionary is empty", () => {
    const empty = speechNormalizer([]);
    for (const raw of ["$25", "€25 million", "AUD 42.5bn", "10 GW", "Lab7", "@studio_4", "~$10"]) {
      expect(() => empty(raw), raw).toThrow(/pronunciation/);
    }
    expect(empty("25 items, +15.25%, 10-12%, 1920s, the 21st")).toBe(
      "twenty five items, plus fifteen point two five percent, ten to twelve percent, nineteen twenties, the twenty first",
    );
  });

  it.each([
    ["€25 billion", "twenty five billion euros"],
    ["$2.50m", "two point five zero million dollars"],
    ["AUD 42.5bn", "forty two point five billion Australian dollars"],
    ["GBP 8.5 million", "eight point five million pounds"],
    ["1,234,500 CHF", "one million two hundred thirty four thousand five hundred Swiss francs"],
    ["+15.25%", "plus fifteen point two five percent"],
    ["-12%", "minus twelve percent"],
    ["~£3–5m", "about three to five million pounds"],
    ["<30 GW", "less than thirty gigawatts"],
    [">9.3GWh", "more than nine point three gigawatt hours"],
    ["4 MWp", "four megawatts peak"],
    ["Group A / B and Phase A–B", "Group A and B and Phase A to B"],
    ["1920s", "nineteen twenties"],
    ["the 21st", "the twenty first"],
    ["Lab7 and M4X", "Lab seven and M four X"],
    ["10-Q Q1 R&D", "ten Q first quarter R and D"],
    ["Blue Orchid (@BlueOrchid) and @bright_lake", "Blue Orchid and Bright Lake"],
    ["@studio_4 report", "Studio Four report"],
    ["US$1.2bn", "one point two billion U S dollars"],
    ["10-12%", "ten to twelve percent"],
  ])("speaks %s", (raw, spoken) => expect(say(raw)).toBe(spoken));

  it.each([
    "¤30",
    "¥120",
    "5Q4",
    "123ABC",
    "X-12",
    "studio_4",
    "@other_4",
    "3.2.1",
    "3.5th",
    "2.1s",
    "€2%",
    "$3#",
    "£1,23",
    "123/5",
    "9/4/2027",
    "9/4-2027",
    "AI-1.23",
    "9//4",
    "€9/4",
    "24:01",
    "13:60",
    "13:51:02",
    "v1.9.0beta",
    "GLP-1.5",
    "YC / QQZ",
    "Funding /",
    "GPU #",
    "8 QQZ",
    "2 Ω±",
    "@",
    "25%+",
    "2020-03-14",
  ])("refuses ambiguous input %s", (raw) => expect(() => say(raw)).toThrow(/pronunciation/));

  it("uses categorized handle entries and edition overrides ahead of global entries", () => {
    const local = speechNormalizer(
      fixtureDictionary,
      [
        { token: "Lab7", spoken: "Lab seventh", category: "term" },
        { token: "@Lab7", spoken: "Lab Seven Account", category: "handle" },
      ],
    );
    expect(local("Lab7 (@Lab7)")).toBe("Lab seventh");
    expect(local("@Lab7")).toBe("Lab Seven Account");
    expect(local("Lab7")).toBe("Lab seventh");
  });

  it("validates custom dictionary currencies and units dynamically in transcript checks", () => {
    const custom = speechNormalizer([
      { token: "SEK", spoken: "Swedish kronor", category: "currency" },
      { token: "km/h", spoken: "kilometers per hour", category: "unit" },
    ]);
    const expectedCustom = custom("Northline paid SEK 500 and reached 120 km/h during testing today.");
    expect(expectedCustom).toBe(
      "Northline paid five hundred Swedish kronor and reached one hundred twenty kilometers per hour during testing today.",
    );
    expect(
      checkTranscript(
        expectedCustom,
        "Northline paid 500 Swedish kronor and reached 120 kilometers per hour during testing today.",
        custom,
      ),
    ).toBe("pass");
    expect(
      checkTranscript(
        expectedCustom,
        "Northline paid 500 and reached 120 kilometers per hour during testing today.",
        custom,
      ),
    ).toBe("mismatch");
  });

  const expected = say("@bluepond raised €25 billion from local investors in a funding round this month.");
  it("accepts equivalent figures and minor wording differences", () => {
    expect(
      checkTranscript(
        expected,
        "Bluepond raised 25 billion euros from local investors in the funding round this month.",
        say,
      ),
    ).toBe("pass");
  });

  it.each(["€2.5 billion", "€25 million", "£25 billion", "25 billion", "€25 billion and $1"])(
    "blocks changed facts %s",
    (amount) => {
      expect(
        checkTranscript(
          expected,
          `Bluepond raised ${amount} from local investors in a funding round this month.`,
          say,
        ),
      ).not.toBe("pass");
    },
  );

  it("rejects a changed name, short input, missing ending and empty audio transcript", () => {
    expect(checkTranscript(expected, expected.replace("Bluepond", "Greenpond"), say)).toBe("mismatch");
    expect(checkTranscript(expected, expected.replace("local investors", "no local investors"), say)).toBe("mismatch");
    for (const s of ["", expected.slice(0, -6), expected + "…", expected + "...", "Bluepond raised €25 billion"]) {
      expect(checkTranscript(expected, s, say)).toBe("inconclusive");
    }
  });

  it("keeps numeric qualifiers and ordinals in the fact comparison", () => {
    const source = say("The eleventh round attracted more than €25 billion from local investors this month.");
    for (const changed of [source.replace("eleventh", "twelfth"), source.replace("more than", "less than")]) {
      expect(checkTranscript(source, changed, say)).toBe("mismatch");
    }
  });

  it("retries a failed turn and verifies its final sentences separately before assembly", async () => {
    const synthesize = vi.fn(async (text: string) => Buffer.from(text));
    const transcribe = vi
      .fn(async (bytes: Buffer) => bytes.toString())
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("Wrong.");
    const result = await renderVerified([{ text: "First sentence. Next sentence.", voice: "demo" }], say, {
      synthesize,
      transcribe,
    });
    expect(synthesize.mock.calls.map((c) => c[0])).toEqual([
      "First sentence. Next sentence.",
      "First sentence. Next sentence.",
      "First sentence.",
      "Next sentence.",
    ]);
    expect(result.toString()).toBe("First sentence.Next sentence.");
  });

  it("never returns earlier audio on permanent failure", async () => {
    const transcribe = vi.fn(async () => "").mockResolvedValueOnce("Valid.");
    await expect(
      renderVerified(
        [
          { text: "Valid.", voice: "demo" },
          { text: "Another.", voice: "demo" },
        ],
        say,
        { synthesize: async (t) => Buffer.from(t), transcribe },
      ),
    ).rejects.toThrow("turn 2 failed verification (inconclusive)");
    expect(transcribe).toHaveBeenCalledTimes(4);
  });
});

describe("grounded panel", () => {
  const format: AudioFormat = {
    kind: "discussion",
    enabled: true,
    prompt: "Discuss each reported section with short factual turns.",
    section_order: ["Alpha", "Beta"],
    coverage_target: 75,
    hosts: [
      { name: "Mara", role: "Introduce each section and ask clarifying questions", voice: "VoiceA" },
      { name: "Devon", role: "Explain the reported figures and evidence", voice: "VoiceB" },
      { name: "Tessa", role: "Summarize caveats and open questions", voice: "VoiceC" },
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

  it("honors configured order, exact hosts and source quantities", () => {
    expect(sections.map((s) => s.heading)).toEqual(["Alpha.", "Beta.", "Gamma."]);
    expect(validateScript(turns, sections, format, say)[0].text).toContain("twenty five million euros");
    expect(orderedSections("## First\n- Report\n## Last\n- Notes", ["Last"])[0].heading).toBe("Last.");
  });

  it.each([0, 1])("reports too few turns for a panel given %i", (count) => {
    expect(() => validateScript(turns.slice(0, count), sections, format, say)).toThrow("returned too few turns");
  });

  it("names the absent configured speakers when one host takes every turn", () => {
    const singleHost = turns.map((turn) => ({ ...turn, speaker: turns[0].speaker }));
    const missing = format.hosts.slice(1).map(({ name }) => name).join(", ");
    expect(() => validateScript(singleHost, sections, format, say)).toThrow(`missing configured speakers: ${missing}.`);
  });

  it.each([
    { speaker: "Other" },
    { speaker: turns[1].speaker },
    { section: 2 },
    { text: "Coast raised €25 billion." },
    { text: "Coast raised $25 million." },
    { text: "Coast raised €2.5 million." },
    { text: "Coast raised thirty million euros." },
    { text: "Unrelated questions?" },
    { text: "Coast raised €25 million and" },
  ])("rejects a bad turn", (patch) => {
    expect(() => validateScript([{ ...turns[0], ...patch }, ...turns.slice(1)], sections, format, say)).toThrow();
  });

  it("counts matched items within a long section, not just section labels", () => {
    const expanded = sections.map((s) => ({ ...s, items: [...s.items, "A separate technology report."] }));
    expect(() => validateScript(turns, expanded, format, say)).toThrow("coverage");
    expect(validateScript(turns, expanded, { ...format, coverage_target: 50 }, say)).toHaveLength(3);
  });
});

describe("public global pronunciation seed", () => {
  const freshSeedSql = readFileSync(new URL("../../../tools/db/seeds/recap-pronunciations.sql", import.meta.url), "utf8");
  const upgradeSql = readFileSync(
    new URL("../../../tools/db/migrations/recap-audio-formats.up.sql", import.meta.url),
    "utf8",
  );
  const freshEntries = parseGlobalSeedRows(freshSeedSql);
  const upgradeEntries = parseGlobalSeedRows(upgradeSql);

  it("keeps the fresh-install seed and upgrade migration identical and valid", () => {
    expect(freshEntries).toHaveLength(68);
    expect(upgradeEntries).toEqual(freshEntries);
    expect(() => validatePronunciations(freshEntries)).not.toThrow();
  });

  it("normalizes common acronyms, units and currencies using only the public seed", () => {
    const seededSay = speechNormalizer(freshEntries);
    expect(seededSay("The CEO of an AI startup in the US led an IPO.")).toBe(
      "The C E O of an A I startup in the U S led an I P O.",
    );
    expect(seededSay("EUR 50 million and USD 25 million plus US$1.2bn in the EU and US.")).toBe(
      "fifty million euros and twenty five million U S dollars plus one point two billion U S dollars in the E U and U S.",
    );
    expect(seededSay("Yields moved +25 bps, or 10-20 bps, quoted in bps.")).toBe(
      "Yields moved plus twenty five basis points, or ten to twenty basis points, quoted in basis points.",
    );
    expect(seededSay("Pre-seed/Seed and pre-seed / seed rounds for A/B, A-B, A–B and A—B tests.")).toBe(
      "Pre seed and seed and pre seed and seed rounds for A and B, A to B, A to B and A to B tests.",
    );
    expect(seededSay("5G, 4G, 3D, 2D, 10-Q and 10-K filings.")).toBe(
      "five G, four G, three D, two D, ten Q and ten K filings.",
    );
    expect(seededSay("GMV, VC, VCs, ARR, MRR, CFO, CTO, SaaS, M&A, EBITDA, B2B, B2C, ROI and R&D.")).toBe(
      "G M V, V C, V Cs, A R R, M R R, C F O, C T O, sass, M and A, ebitda, B to B, B to C, R O I and R and D.",
    );
    expect(seededSay("Q1, Q2, Q3 and Q4 across the U.S., U.K., US, UK and EU.")).toBe(
      "first quarter, second quarter, third quarter and fourth quarter across the U S, U K, U S, U K and E U.",
    );
    expect(() => seededSay("5Q4")).toThrow(/pronunciation/);
    expect(() => seededSay("Unknown QQZ acronym.")).toThrow(/pronunciation/);

    const bpsExpected = seededSay("Spreads widened 25 bps in bond markets today.");
    expect(checkTranscript(bpsExpected, "Spreads widened 25 basis points in bond markets today.", seededSay)).toBe(
      "pass",
    );
    expect(checkTranscript(bpsExpected, "Spreads widened 25 percent in bond markets today.", seededSay)).toBe(
      "mismatch",
    );
  });
});
