import { currencies, defaultDictionary, units, type Pronunciation } from "./config.js";
import { TtsInputBudgetError } from "../lib/ttsAudio.js";

const small = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const tens = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const scales = ["", "thousand", "million", "billion", "trillion", "quadrillion"];
const shortcuts: Record<string,string> = { k:"thousand", m:"million", mn:"million", b:"billion", bn:"billion", t:"trillion", tn:"trillion" };
function integer(n: number): string {
  if (n < 20) return small[n];
  if (n < 100) return tens[Math.floor(n/10)] + (n%10 ? " " + small[n%10] : "");
  const group = n < 1000 ? 0 : Math.floor((String(n).length - 1)/3);
  const divisor = group ? 1000 ** group : 100;
  return integer(Math.floor(n/divisor)) + " " + (scales[group] || "hundred") + (n%divisor ? " " + integer(n%divisor) : "");
}
function unsafe():never {
  throw new TtsInputBudgetError("unrecognized number, symbol or abbreviation. Spell it out or add a pronunciation in Recaps settings.");
}
function numberWords(raw: string): string {
  const [whole, fraction] = raw.replaceAll(",", "").split(".");
  if (!Number.isSafeInteger(Number(whole)) || /^0\d/.test(whole) || fraction?.length > 12) unsafe();
  return integer(Number(whole)) + (fraction ? " point " + [...fraction].map(d=>small[Number(d)]).join(" ") : "");
}
const escaped = (s:string) => s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
const choices = (values:string[]) => values.sort((a,b)=>b.length-a.length).map(escaped).join("|");
const money = choices(Object.keys(currencies));
const unit = choices(Object.keys(units));
const amount = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const scale = "thousand|million|billion|trillion|[kK]|[mM][nN]?|[bB][nN]?|[tT][nN]?";
// Bound both ends. Unknown mixed identifiers must survive the scan and be refused.
const quantity = new RegExp(String.raw`(?<![\p{L}\p{N}_])([+−-]?)\s*(${money})?\s*(${amount})(?:\s*(${scale})(?![\p{L}\p{N}]))?(?:\s*(%|${money}|${unit}))?(?![\p{L}\p{N}_])`, "gu");
const range = new RegExp(String.raw`(\d(?:\s*(?:${scale}|%|${unit}))?)\s*[-–—]\s*(?=(?:${money})?\s*\d)`, "gu");
const moneyRange = new RegExp(String.raw`(?<![\p{L}\p{N}])(${money})\s*(${amount})\s*[-–—]\s*(${amount})(?:\s*(${scale}))?(?![\p{L}\p{N}])`,"gu");
const sameName = (s:string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");

export function speechNormalizer(entries:Pronunciation[]=defaultDictionary, overrides:Pronunciation[]=[]) {
  const dict = new Map([...entries,...overrides].map(e=>[e.token,e.spoken]));
  const lookup = (key:string) => dict.get(key) ?? unsafe();
  const words = [...dict.keys()].filter(k=>!Object.hasOwn(currencies,k) && !Object.hasOwn(units,k));
  const term = words.length ? new RegExp(String.raw`(?<![\p{L}\p{N}_@])(?:${choices(words)})(?![\p{L}\p{N}_$])`,"gu") : null;
  // Protect explicit dictionary expansions from being parsed again as scales or identifiers.
  const protectedWords = new Map(words.map((key,i)=>[key,String.fromCharCode(0xe000+i)]));
  return (raw:string, transcript=false) => {
    let s = raw.normalize("NFC").replace(/\s+/g," ").trim();
    // Remove only handles that duplicate the immediately preceding display name.
    s = s.replace(/\s*\(@([\p{L}\p{N}_]+)\)/gu,(match,handle,i) => {
      const before = s.slice(Math.max(0,i-160),i).split(/\s+/).slice(-6);
      return before.some((_,j)=>sameName(before.slice(j).join(""))===sameName(handle)) ? "" : match;
    });
    if (/[\ue000-\uf8ff]/.test(s)) unsafe();
    s=s.replace(/\s*\/\s*/g,"/");
    if (term) s=s.replace(term,key=>protectedWords.get(key));
    s=s.replace(/(?<![\p{L}\p{N}])@([\p{L}\p{N}_]+)/gu,(_,name)=>{
      if (protectedWords.has(name)) return protectedWords.get(name);
      if (/\d/.test(name) || !/\p{L}/u.test(name)) unsafe();
      return name.replaceAll("_"," ").replace(/\b\p{L}/gu,c=>c.toUpperCase());
    });
    if (/\d[.,]\d+(?:st|nd|rd|th|s)\b/.test(s)) unsafe();
    s=s.replace(/([~≈><])\s*(?=[\d$€£₹+−-]|[A-Z]{3}\s*\d)/g,(_,op)=>({"~":"about ","≈":"about ",">":"more than ","<":"less than "})[op])
      .replace(/\b(\d{2})00s\b/g,(_,century)=>+century%10===0 ? integer(+century/10)+" thousands" : integer(+century)+" hundreds")
      .replace(/\b(\d{2})([1-9])0s\b/g,(_,century,decade)=>integer(+century)+" "+tens[+decade].replace(/y$/,"ies"))
      .replace(/\b(\d+)(st|nd|rd|th)\b/g,(_,n,suffix)=>{
        const last=+n%100;
        const expected=last>=11 && last<=13 ? "th" : ["th","st","nd","rd"][last%10] ?? "th";
        if(suffix!==expected) unsafe();
        return numberWords(n).replace(/[a-z]+$/,w=>({one:"first",two:"second",three:"third",five:"fifth",eight:"eighth",nine:"ninth",twelve:"twelfth"})[w] ?? w.replace(/y$/,"ie")+"th");
      });
    if (/\d,\d{1,2}(?!\d)|\d,\d{4}|\d\.\d+\.\d|\d\s*[-–—]\s*\d+\s*[-–—]\s*\d|(?<!\d)\.\d/.test(s)) unsafe();
    if (/\p{L}-\d|\d[-.]\p{Lu}|\d[/\\:]\d|\d\s*[-–—]\s*$|\d{1,3},\d{3}\.\d+,\d/u.test(s)) unsafe();
    s=s.replace(moneyRange,(_,currency,low,high,magnitude)=>low+" to "+currency+high+(magnitude??""));
    s=s.replace(range,"$1 to ");
    s=s.replace(quantity,(_match,sign,prefix,n,magnitude,suffix)=>{
      if (prefix && suffix) unsafe();
      const spoken=numberWords(n);
      const size=magnitude ? shortcuts[magnitude.toLowerCase()] || magnitude : "";
      const label=suffix==="%" ? "percent" : prefix || suffix ? lookup(prefix || suffix) : "";
      return " "+[sign==="+"?"plus":sign?"minus":"",spoken,size,label].filter(Boolean).join(" ");
    }).trim().replace(/\s+/g," ");
    s=s.replace(new RegExp(String.raw`\b(?:${unit}|${money})\b`,"gu"),lookup);
    s=s.replace(/[\ue000-\uf8ff]/g,c=>lookup(words[c.charCodeAt(0)-0xe000]));
    // Reject unknown acronyms and identifiers. Recognition can itself capitalize words.
    if (!s || !/\p{L}/u.test(s) || /[^\p{L}\p{M}\s.,!?;:'"()“”‘’…–—-]/u.test(s) ||
        (!transcript && /\b[A-Z]{2,}\b/.test(s))) unsafe();
    return s;
  };
}

const numeric = new Set([...small,...tens,...scales,"hundred","point","percent","plus","minus","half","double","triple",
  "first","second","third","fourth","fifth","sixth","seventh","eighth","ninth","tenth","eleventh","twelfth","hundredth","about","more_than","less_than",
  ...small.slice(13).map(n=>n+"th"),...scales.slice(1).map(n=>n+"th"),...tens.slice(2).map(t=>t.replace(/y$/,"ieth")),
  ...tens.slice(2).map(t=>t.replace(/y$/,"ies"))]);
const labels = /\b(?:australian dollars?|canadian dollars?|hong kong dollars?|singapore dollars?|swiss francs?|japanese yen|indian rupees?|chinese yuan|dollars?|euros?|pounds?|francs?|yen|yuan|rupees?|(?:giga|tera|mega|kilo)watts?(?: hours?| peak)?|basis points?|kilograms?|kilometers?)\b/g;
function tokens(text:string) {
  return text.toLowerCase().replace(/\bu\.?\s*s\.? (?=dollars?\b)/g,"").replace(/\bper cent\b/g,"percent")
    .replace(/\b(more|less) than\b/g,"$1_than").replace(/\b(?:around|approximately|roughly)\b/g,"about")
    .replace(labels,label=>label.replace(/s$/,"").replaceAll(" ","_")).match(/[\p{L}\p{M}_]+/gu) ?? [];
}
function factGroups(text:string) {
  const groups:string[][]=[];
  let current:string[]=[];
  const words=tokens(text);
  for(const [i,token] of words.entries()){
    if(["about","more_than","less_than"].includes(token) && !numeric.has(words[i+1])) {current=[];continue;}
    if(numeric.has(token) || /(?:dollar|euro|pound|franc|yen|yuan|rupee|watt|_hour|_peak|_point|kilogram|kilometer)$/.test(token)) {
      if(!current.length) groups.push(current);
      current.push(token);
    } else if(token!=="and" || current.at(-1)!=="hundred") current=[];
  }
  return groups;
}

export function facts(text:string) {
  return factGroups(text).map(group=>group.join(" "));
}
export function checkTranscript(expected:string, raw:string, normalize:ReturnType<typeof speechNormalizer>) {
  if (!raw?.trim() || raw.length > 32_000 || /(?:…|\.{3,})["”’)]?\s*$/.test(raw)) return "inconclusive";
  let heard:string;
  try { heard=normalize(raw,true); } catch { return "inconclusive"; }
  const a=tokens(expected), b=tokens(heard);
  if (!b.length || (b.length<a.length && b.every((word,i)=>word===a[i])) ||
      b.length < a.length*0.85 || a.slice(-2).join(" ") !== b.slice(-Math.min(a.length,2)).join(" ")) return "inconclusive";
  const negations=(words:string[])=>words.filter(word=>["no","not","never","without"].includes(word)).join("|");
  if (negations(a)!==negations(b) || facts(expected).join("|")!==facts(heard).join("|")) return "mismatch";
  const names=new Set((expected.match(/(?<!\p{L})\p{Lu}[\p{L}\p{M}]*/gu)??[]).map(s=>s.toLowerCase()));
  // Monotone alignment prevents a bag of the right words masking reordered names and amounts.
  let matched=0, cursor=0;
  for(const word of a) {
    let i=cursor;
    while(i<b.length && i<cursor+6 && b[i]!==word) i++;
    if(b[i]===word) {matched++;cursor=i+1;}
    else if(names.has(word) || word==="not" || word==="no") return "mismatch";
  }
  if(matched<a.length*0.85 || matched<b.length*0.85) return "inconclusive";
  return "pass";
}
