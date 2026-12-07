import {describe,expect,it,vi} from "vitest";
import {DEFAULT_PROMPTS,CITATION_CONTRACT,BULLET_EMOJI_RULE,YOUTUBE_RULE} from "../lib/prompts.js";
import {appendRecapOutputLanguage} from "../lib/recapLanguage.js";
import {buildRecapPresentationPolicy} from "../lib/feedRecapPolicy.js";
import {defaultEditions} from "./defaults.js";
import {composeRecapPrompt} from "./compose.js";
import {evaluatePredicate,validatePredicate} from "./predicate.js";
import {selectImages} from "./imageSelector.js";
import {validateModule} from "./validate.js";
import {resolveWidgetSelection,widgetSelectionForEdit} from "./widgetSelection.js";
import {customModules} from "./custom/registry.js";
import type {CustomRecapModule,ImageSelector,Predicate,RecapItem} from "./types.js";

describe("default edition composition",()=>{
  const pool:RecapItem[]=["rss","youtube","podcast","polymarket"].map((feed_type,i)=>({feed_type,id:String(i),ai_summary:"A completed brief",podcast_transcript_status:"complete"}));
  it.each([undefined,"Saved format"])("composes the expected contract with a default or saved main prompt",customPrompt=>{
    const [plan]=defaultEditions();
    const modules=customPrompt?plan.modules.map(m=>m.key==="main"?{...m,prompt_snippet:customPrompt}:m):plan.modules;
    const result=composeRecapPrompt(plan.edition,modules,pool);
    const withoutFraming=result.system.replace(/\n\n[^\n]+ \(section "[^"]+", placement after_body\):\n/g,"\n");
    const expected=customPrompt || DEFAULT_PROMPTS.morning;
    expect(withoutFraming).toBe(appendRecapOutputLanguage(expected+CITATION_CONTRACT+BULLET_EMOJI_RULE,undefined));
    expect(composeRecapPrompt(plan.edition,plan.modules,[]).modulesUsed).toEqual([]);
  });
  it("frames a research policy module once in place without duplicating the immutable rule",()=>{
    const feed="22222222-2222-4222-8222-222222222222";
    const material=[{feed_id:feed,feed_type:"rss",recap_placement:"research",recap_priority:"high"}];
    const researchRule=buildRecapPresentationPolicy([{feed_id:"reference",recap_placement:"research"}]).split("\n").find(line=>line.startsWith("Placement research:"));
    const [plan]=defaultEditions();
    const modules=[
      ...plan.modules.map(m=>m.key==="main"?{...m,prompt_snippet:"Saved body"}:m),
      validateModule({key:"research",title:"Research & Tracking",kind:"prose",renderer:"prose_block",placement:"after_body",
        position:plan.modules.length,inputs:{sources:{placement:"research"},claim:"shared"},prompt_snippet:researchRule}),
    ];
    const result=composeRecapPrompt(plan.edition,modules,material);
    const unframed=result.system.replace(/^RESEARCH & TRACKING \(section "Research & Tracking", placement after_body\):\n/m,"");
    expect(unframed).toBe(appendRecapOutputLanguage("Saved body"+CITATION_CONTRACT+BULLET_EMOJI_RULE+buildRecapPresentationPolicy(material),undefined));
  });
  it("claims an exclusive image feed before the main body and preserves generic source rules",()=>{
    const feed="11111111-1111-4111-8111-111111111111";
    const gallery=validateModule({key:"sample_gallery",title:"Sample gallery",kind:"images",renderer:"image_gallery",
      position:0,placement:"after_body",prompt_snippet:"Describe the photos.",
      inputs:{sources:{feed_ids:[feed]},claim:"exclusive"},
      image_selector:{from:["content_images","article_image"],max_per_item:12,max_total:48,dedupe:"url",mode:"gallery"}});
    const [plan]=defaultEditions();
    const modules=[gallery,...plan.modules.map((m,i)=>({...m,position:i+1,...(m.key==="main"?{prompt_snippet:"Saved"}:{})}))];
    const result=composeRecapPrompt(plan.edition,modules,[{id:"a",feed_id:feed},{id:"b"}]);
    expect(result.claims.sample_gallery).toEqual([0]);
    expect(result.claims.main).toEqual([1]);
    expect(result.system).toContain("Describe the photos.");
    expect(result.system).not.toContain(YOUTUBE_RULE);
  });
});
describe("edition widget selection",()=>{
  const place={id:"sample",city:"Sample",lat:0,lon:0};
  const watched={symbol:"SMP",label:"Sample",offHoursMode:"off"} as const;
  it("preserves an explicit list even when it matches every sidebar entry",()=>{
    const weather=validateModule({key:"weather",title:"Weather",kind:"data_widget",renderer:"weather",placement:"after_body",
      widget_config:{selection:"explicit",locations:[place]}});
    const markets=validateModule({key:"markets",title:"Markets",kind:"data_widget",renderer:"markets",placement:"after_body",
      widget_config:{selection:"explicit",tickers:[watched]}});
    expect(resolveWidgetSelection("weather",weather.widget_config,{})).toMatchObject({selection:"explicit",locations:[place]});
    expect(resolveWidgetSelection("markets",markets.widget_config,{})).toMatchObject({selection:"explicit",tickers:[watched]});
  });
  it("lets an editor clear an edition list or return it to shared",()=>{
    const weather=validateModule({key:"weather",title:"Weather",kind:"data_widget",renderer:"weather",placement:"after_body",
      widget_config:{selection:"shared",locations:[place]}});
    const cleared=widgetSelectionForEdit({...weather,widget_config:{...weather.widget_config,locations:[]}},weather);
    const prefs={weather:{locations:[place]}};
    expect(resolveWidgetSelection("weather",cleared.widget_config,prefs)).toMatchObject({selection:"explicit",locations:[]});
    const shared=widgetSelectionForEdit({...cleared,widget_config:{...cleared.widget_config,selection:"shared"}},cleared);
    expect(resolveWidgetSelection("weather",shared.widget_config,prefs)).toMatchObject({selection:"shared",locations:[place]});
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
