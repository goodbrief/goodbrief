import {describe,expect,it,vi} from "vitest";
import {DEFAULT_PROMPTS,CITATION_CONTRACT,BULLET_EMOJI_RULE,YOUTUBE_RULE,PODCAST_RULE,PREDICTION_RULE} from "../lib/prompts.js";
import {appendRecapOutputLanguage} from "../lib/recapLanguage.js";
import {buildRecapPresentationPolicy} from "../lib/feedRecapPolicy.js";
import {planLegacy} from "./legacyImport.js";
import {composeRecapPrompt} from "./compose.js";
import {evaluatePredicate,validatePredicate} from "./predicate.js";
import {selectImages} from "./imageSelector.js";
import {validateModule} from "./validate.js";
import {customModules} from "./custom/registry.js";
import type {CustomRecapModule,ImageSelector,Predicate,RecapItem} from "./types.js";

describe("legacy shadow equivalence",()=>{
  const pool:RecapItem[]=["rss","youtube","podcast","polymarket"].map((feed_type,i)=>({feed_type,id:String(i),ai_summary:"A completed brief",podcast_transcript_status:"complete"}));
  it.each([undefined,"Saved format"])("retains the complete legacy contract with a default or saved main prompt",customPrompt=>{
    const prefs={recaps:{morning:{customPrompt}}};
    const [plan]=planLegacy(prefs,[]);
    const result=composeRecapPrompt(plan.edition,plan.modules,pool);
    const withoutFraming=result.system.replace(/\n\n[^\n]+ \(section "[^"]+", placement after_body\):\n/g,"\n");
    const expected=customPrompt?[customPrompt,YOUTUBE_RULE,PODCAST_RULE,PREDICTION_RULE].join("\n"):DEFAULT_PROMPTS.morning;
    expect(withoutFraming).toBe(appendRecapOutputLanguage(expected+CITATION_CONTRACT+BULLET_EMOJI_RULE,undefined));
  });
  it("keeps an imported research policy exactly once at its legacy position",()=>{
    const feed="22222222-2222-4222-8222-222222222222";
    const material=[{feed_id:feed,feed_type:"rss",recap_placement:"research",recap_priority:"high"}];
    const [plan]=planLegacy({recaps:{morning:{customPrompt:"Saved body"}}},[{id:feed,feed_type:"rss",recap_placement:"research"}]);
    const result=composeRecapPrompt(plan.edition,plan.modules,material);
    const unframed=result.system.replace(/^RESEARCH & TRACKING \(section "Research & Tracking", placement after_body\):\n/m,"");
    expect(unframed).toBe(appendRecapOutputLanguage("Saved body"+CITATION_CONTRACT+BULLET_EMOJI_RULE+buildRecapPresentationPolicy(material),undefined));
  });
  it("claims an imported image feed before the main body and preserves generic source rules",()=>{
    const feed="11111111-1111-4111-8111-111111111111";
    const [plan]=planLegacy({recaps:{morning:{customPrompt:"Saved"}}},[{id:feed,feed_type:"rss",extraction_config:{recap_section:"sample_gallery"}}],
      {sectionSnippets:{sample_gallery:{title:"Sample gallery",snippet:"Describe the photos."}}});
    const result=composeRecapPrompt(plan.edition,plan.modules,[{id:"a",feed_id:feed},{id:"b"}]);
    expect(result.claims.sample_gallery).toEqual([0]);
    expect(result.claims.main).toEqual([1]);
    expect(result.system).toContain("Describe the photos.");
    expect(result.system).not.toContain(YOUTUBE_RULE);
  });
});
describe("bounded predicates and selectors",()=>{
  it("bounds nesting, nodes and evaluation steps, including a negated match",()=>{
    let p:Predicate={field:"title",op:"exists"};
    for(let i=0;i<6;i++)p={not:p};
    expect(()=>validatePredicate(p)).toThrow();
    expect(()=>validatePredicate({any:Array(51).fill({field:"title",op:"exists"})})).toThrow();
    expect(()=>validatePredicate({field:"title",op:"matches",value:"(a+)+"})).toThrow();
    expect(evaluatePredicate({not:{field:"title",op:"matches",value:"a*a*a*b"}},{title:"a".repeat(1000)},32)).toBe(false);
    expect(evaluatePredicate({field:"title",op:"matches",value:"^[a-z]+[0-9]?$"},{title:"sample2"})).toBe(true);
  });
  it("enforces per-item/total caps, exact hosts, URL deduplication and escapes captions",()=>{
    const sel:ImageSelector={from:["content_images"],mode:"gallery",host_allow:["example.test"],dedupe:"url",max_per_item:1,max_total:2,caption_template:"{{caption}} / {{title}}"};
    const item={id:"a",title:"<sample>",content:'<img src="https://other.test/drop"><img src="https://example.test/a" alt="&lt;photo&gt;"><img src="https://example.test/b">'};
    const photos=selectImages(sel,[item,{...item,id:"b"},{...item,id:"c"}]);
    expect([...photos.keys()]).toEqual(["a","b"]);
    expect(photos.get("a")[0]).toMatchObject({url:"https://example.test/a",caption:"&lt;photo&gt; / &lt;sample&gt;"});
    expect(photos.get("b")[0].url).toBe("https://example.test/b");
  });
});
describe("isolated operator modules",()=>{
  const fixture:CustomRecapModule={id:"sample",owner:"public",version:1,description:"Synthetic fixture",inputs:{type:"array"},output:{type:"string"},
    permissions:{data:["article"],network:false,secrets:false},limits:{timeMs:20,outputBytes:10,items:2},render:()=>"ok"};
  it.each([()=>{throw new Error("fixture");},()=>{for(;;){/* synchronous deadline fixture */}},()=>"long".repeat(8)])("skips failing renderers and preserves later sections",render=>{
    const entries=customModules as CustomRecapModule[];
    entries.push({...fixture,render});
    try{
      const module=validateModule({key:"sample",kind:"custom",renderer:"list",title:"Sample",custom_ref:{registry_id:"sample",version:1},inputs:{sources:{},claim:"exclusive"}});
      const main=validateModule({key:"main",kind:"prose",renderer:"prose_sections",title:"Main",prompt_snippet:"A briefing."});
      const result=composeRecapPrompt({key:"morning",label:"Morning"},[module,main],[{title:"Headline"}]);
      expect(result.notes).toEqual(["Skipped custom module sample"]);
      expect(result.modulesUsed.map(m=>m.key)).toEqual(["main"]);
      expect(result.claims.main).toEqual([0]);
      expect(result.system).toContain("A briefing.");
    }finally{entries.pop();vi.restoreAllMocks();}
  });
});
