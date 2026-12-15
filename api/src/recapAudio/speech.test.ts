import { describe,expect,it,vi } from "vitest";
import { checkTranscript, speechNormalizer } from "./speech.js";
import { defaultAudio,defaultDictionary } from "./config.js";
import { renderVerified } from "./render.js";
import { orderedSections, validateScript } from "./script.js";

const say=speechNormalizer();
describe("spoken facts",()=>{
  it.each([
    ["€25 billion","twenty five billion euros"],["$2.50m","two point five zero million dollars"],
    ["AUD 42.5bn","forty two point five billion Australian dollars"],["GBP 8.5 million","eight point five million pounds"],
    ["1,234,500 CHF","one million two hundred thirty four thousand five hundred Swiss francs"],
    ["+15.25%","plus fifteen point two five percent"],["-12%","minus twelve percent"],
    ["~£3–5m","about three to five million pounds"],["<30 GW","less than thirty gigawatts"],
    [">9.3GWh","more than nine point three gigawatt hours"],["4 MWp","four megawatts peak"],
    ["Pre-seed / Seed and Series A–B","Pre seed and seed and Series A to B"],
    ["1920s","nineteen twenties"],["the 21st","the twenty first"],["20VC and a16z","twenty V C and A sixteen Z"],
    ["10-Q GMV","ten Q G M V"],["25 B2B deals","twenty five B to B deals"],
    ["Blue Orchid (@BlueOrchid) and @bright_lake","Blue Orchid and Bright Lake"],
    ["US$1.2bn","one point two billion U S dollars"],["10-12%","ten to twelve percent"],
  ])("speaks %s", (raw,spoken)=>expect(say(raw)).toBe(spoken));
  it.each(["¤30","¥120","5Q4","123ABC","X-12","@studio_4","3.2.1","3.5th","2.1s","€2%","$3#","£1,23","123/5","8 QQZ","2 Ω±","@","25%+","2020-03-14"])("refuses ambiguous input %s",raw=>expect(()=>say(raw)).toThrow(/pronunciation/));
  it("uses explicit digit names and edition pronunciations ahead of global entries",()=>{
    const local=speechNormalizer([...defaultDictionary,{token:"Lab7",spoken:"Lab seven"}],[{token:"Lab7",spoken:"Lab seventh"}]);
    expect(local("Lab7 (@Lab7)")).toBe("Lab seventh");
    expect(local("@Lab7")).toBe("Lab seventh");
  });
  const expected=say("@bluepond raised €25 billion from local investors in a funding round this week.");
  it("accepts equivalent figures and minor wording differences",()=>{
    expect(checkTranscript(expected,"Bluepond raised 25 billion euros from local investors in the funding round this week.",say)).toBe("pass");
  });
  it.each(["€2.5 billion","€25 million","£25 billion","25 billion","€25 billion and $1"])("blocks changed facts %s",amount=>{
    expect(checkTranscript(expected,"Bluepond raised "+amount+" from local investors in a funding round this week.",say)).not.toBe("pass");
  });
  it("rejects a changed name, short input, missing ending and empty audio transcript",()=>{
    expect(checkTranscript(expected,expected.replace("Bluepond","Greenpond"),say)).toBe("mismatch");
    expect(checkTranscript(expected,expected.replace("local investors","no local investors"),say)).toBe("mismatch");
    for(const s of ["",expected.slice(0,-6),expected+"…",expected+"...","Bluepond raised €25 billion"]) expect(checkTranscript(expected,s,say)).toBe("inconclusive");
  });
  it("keeps numeric qualifiers and ordinals in the fact comparison",()=>{
    const source=say("The eleventh round attracted more than €25 billion from local investors this week.");
    for (const changed of [source.replace("eleventh","twelfth"),source.replace("more than","less than")])
      expect(checkTranscript(source,changed,say)).toBe("mismatch");
  });
  it("retries a failed turn and verifies its final sentences separately before assembly",async()=>{
    const synthesize=vi.fn(async(text:string)=>Buffer.from(text));
    const transcribe=vi.fn(async(bytes:Buffer)=>bytes.toString()).mockResolvedValueOnce("").mockResolvedValueOnce("Wrong.");
    const result=await renderVerified([{text:"First sentence. Next sentence.",voice:"demo"}],say,{synthesize,transcribe});
    expect(synthesize.mock.calls.map(c=>c[0])).toEqual(["First sentence. Next sentence.","First sentence. Next sentence.","First sentence.","Next sentence."]);
    expect(result.toString()).toBe("First sentence.Next sentence.");
  });
  it("never returns earlier audio on permanent failure",async()=>{
    const transcribe=vi.fn(async()=>"").mockResolvedValueOnce("Valid.");
    await expect(renderVerified([{text:"Valid.",voice:"demo"},{text:"Another.",voice:"demo"}],say,
      {synthesize:async t=>Buffer.from(t),transcribe})).rejects.toThrow("turn 2 failed verification (inconclusive)");
    expect(transcribe).toHaveBeenCalledTimes(4);
  });
});

describe("grounded panel",()=>{
  const format=defaultAudio("weekly_startups").formats[1];
  const sections=orderedSections("## Growth\n- Bluepond bought solar panels.\n## Series A\n- Northbay hired staff.\n## Pre-seed\n- Coast raised €25 million.",format.section_order);
  const turns=format.hosts.map((h,i)=>({speaker:h.name,section:i,text:sections[i].items[0]}));
  it("does not invent a sentence break at a soft wrap",()=>{
    expect(orderedSections("## Recap\n- Bluepond raised\n  €25 billion in a U.S. deal.\n- Next item.",[])[0].items)
      .toEqual(["Bluepond raised €25 billion in a U.S. deal.","Next item."]);
  });
  it("honors configured order, exact hosts and source quantities",()=>{
    expect(sections.map(s=>s.heading)).toEqual(["Pre-seed.","Series A.","Growth."]);
    expect(validateScript(turns,sections,format,say)[0].text).toContain("twenty five million euros");
    expect(orderedSections("## First\n- Report\n## Last\n- Notes",["Last"])[0].heading).toBe("Last.");
  });
  it.each([{speaker:"Other"},{speaker:turns[1].speaker},{section:2},{text:"Coast raised €25 billion."},
    {text:"Coast raised $25 million."},{text:"Coast raised €2.5 million."},{text:"Coast raised thirty million euros."},
    {text:"Unrelated questions?"},{text:"Coast raised €25 million and"}])("rejects a bad turn",patch=>{
      expect(()=>validateScript([{...turns[0],...patch},...turns.slice(1)],sections,format,say)).toThrow();
    });
  it("counts matched items within a long section, not just section labels",()=>{
    const expanded=sections.map(s=>({...s,items:[...s.items,"A separate technology report."]}));
    expect(()=>validateScript(turns,expanded,format,say)).toThrow("coverage");
    expect(validateScript(turns,expanded,{...format,coverage_target:50},say)).toHaveLength(3);
  });
});
