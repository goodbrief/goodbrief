import { isEmailMarkdownHeading } from "../lib/html.js";
import { fenceUntrustedData, withUntrustedSystemRule } from "../lib/promptFence.js";
import { callLLM, type LLMRequest } from "../lib/llm.js";
import { markdownToSpeechText, MAX_TTS_CHARS, MAX_TTS_CHUNKS, TtsInputBudgetError } from "../lib/ttsAudio.js";
import { scriptContract, groundingContract, type AudioFormat } from "./config.js";
import { facts, type speechNormalizer } from "./speech.js";

type Section = { heading:string; items:string[] };
type Turn = { speaker:string; section:number; text:string };
type Normalize = ReturnType<typeof speechNormalizer>;
export function orderedSections(markdown:string, order:string[]) {
  const sections:Section[]=[];
  let pending:string[]=[];
  const flush=()=>{
    const item=markdownToSpeechText(pending.join(" "));
    pending=[];
    if(!item) return;
    if(!sections.length) sections.push({heading:"",items:[]});
    sections.at(-1).items.push(item);
  };
  for (const line of markdown.split("\n")) {
    // Markdown soft wraps are continuations. Only a block boundary can end an item.
    if (isEmailMarkdownHeading(line) || /^\s*#{5,6}\s/.test(line)) {
      flush();
      const heading=markdownToSpeechText(line);
      if(heading) sections.push({heading,items:[]});
    } else {
      if (!line.trim() || /^\s*[-*]\s/.test(line)) flush();
      if (line.trim()) pending.push(line.trim());
    }
  }
  flush();
  const rank=(s:Section)=>{
    const i=order.findIndex(name=>s.heading.toLowerCase().includes(name.toLowerCase()));
    return i<0 ? order.length : i;
  };
  return sections.sort((a,b)=>rank(a)-rank(b));
}

function reject(reason:string):never { throw new TtsInputBudgetError("discussion script "+reason); }
function keywords(s:string) {
  return new Set(s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu)?.filter(t=>!["with","that","from","this","they","were","their","have","about","what","which","when"].includes(t)));
}
export function validateScript(value:unknown, sections:Section[], format:AudioFormat, normalize:Normalize) {
  if (!Array.isArray(value) || value.length>MAX_TTS_CHUNKS) reject("has an invalid turn count.");
  const speakers = new Set(format.hosts.map(h=>h.name));
  const seen = new Set<string>();
  const bySection = new Map<number,string[]>();
  const turns:Turn[]=[];
  const evidence=new Map<number,string[]>();
  for (const t of value) {
    const n=turns.length+1;
    if (!speakers.has(t?.speaker) || Object.keys(t).some(k=>!["speaker","section","text"].includes(k)) || !Number.isInteger(t.section) || !sections[t.section] ||
        t.section<(turns.at(-1)?.section ?? 0) || typeof t.text!=="string" || !t.text.trim() ||
        t.text.length>4000 || !/[.!?]["”’)]?$/.test(t.text.trim())) reject("has an invalid speaker, section or incomplete sentence at turn "+n+".");
    const text=normalizeTurn(t.text,normalize,n);
    const source=sections[t.section];
    if (!evidence.has(t.section)) evidence.set(t.section,facts(normalizeTurn([source.heading,...source.items].join(" "),normalize,n)));
    const supported=[...evidence.get(t.section)];
    const numbers=facts(text);
    for (const fact of numbers) {
      const index=supported.indexOf(fact);
      if(index<0) reject("contains unsupported figures at turn "+n+".");
      supported.splice(index,1);
    }
    const group=bySection.get(t.section)??[];
    group.push(t.text);
    bySection.set(t.section,group);
    seen.add(t.speaker);
    turns.push({section:t.section,speaker:t.speaker,text});
  }
  if (seen.size!==speakers.size) reject("must use every configured speaker.");
  let covered=0,total=0,represented=0;
  for(const [i,section] of sections.entries()){
    const words=keywords((bySection.get(i)??[]).join(" "));
    let matches=0;
    for(const item of section.items){
      const terms=[...keywords(item)];
      if(terms.length && terms.filter(t=>words.has(t)).length>=Math.ceil(terms.length*0.3)) matches++;
    }
    covered+=matches;
    total+=section.items.length;
    if(matches) represented++;
  }
  if (!total || 100*covered<format.coverage_target*total || 100*represented<format.coverage_target*sections.length)
    reject("fell below the configured item or section coverage target.");
  return turns;
}
export function normalizeTurn(raw:string, normalize:Normalize, index:number) {
  try { return normalize(raw); }
  catch(error) {
    if(error instanceof TtsInputBudgetError) throw new TtsInputBudgetError("turn "+index+" contains an unsafe number, abbreviation or symbol. Correct the text or pronunciation dictionary.");
    throw error;
  }
}

export async function discussion(userId:string, model:string, sections:Section[], format:AudioFormat, normalize:Normalize, checkLease:()=>Promise<void>) {
  const input = sections.filter(s=>s.items.length);
  if (!input.length) reject("needs recap text beneath its headings.");
  const request = async (system:string, data:unknown, responseSchema:LLMRequest["responseSchema"])=>{
    await checkLease();
    const result=await callLLM({userId,model,feature:"recap-audio-script",credentialPolicy:"user-only",
      system:withUntrustedSystemRule(system),messages:[{role:"user",content:fenceUntrustedData("recap",data)}],responseSchema,maxTokens:32768,signal:AbortSignal.timeout(180_000)});
    if (result.finishReason && result.finishReason.toLowerCase()!=="stop" || result.text.length>MAX_TTS_CHARS*2) reject("was incomplete.");
    try {return JSON.parse(result.text);} catch {reject("was invalid.");}
  };
  const script=await request(format.prompt+scriptContract(MAX_TTS_CHUNKS),
    {hosts:format.hosts.map(({name,role})=>({name,role})),coverage_percent:format.coverage_target,sections:input},
    {type:"object",properties:{turns:{type:"array",items:{type:"object",properties:{speaker:{type:"string"},section:{type:"integer"},text:{type:"string"}},required:["speaker","section","text"]}}},required:["turns"]});
  const turns=validateScript(script?.turns,input,format,normalize);
  // Independent grounding review for relationships, unsupported claims and attribution.
  const review=await request(groundingContract,
    {coverage_percent:format.coverage_target,sections:input,turns:script.turns},{type:"object",properties:{grounded:{type:"boolean"}},required:["grounded"]});
  if (review?.grounded!==true) reject("did not pass factual review.");
  return turns;
}
