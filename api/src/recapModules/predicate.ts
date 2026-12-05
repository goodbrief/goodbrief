import { limits } from "./types.js";
import { invalid, type Predicate } from "./types.js";

export const fields = ["title","feed_id","feed_type","feed_title","url","url.host","host","category","published_at","content_source","alt","caption","width","height","portrait","index"];
export const recordPaths = ["title","url","category","image","images","image_url","image_urls","media.url","media.images","price","status","description"];
export const allowedRecordPath = (path:string) => recordPaths.includes(path);
const operators = new Set(["eq","ne","in","contains","starts_with","ends_with","matches","gt","gte","lt","lte","exists"]);
type Atom = { pattern:RegExp; repeat:string };
function parsePattern(pattern:string) {
  if (typeof pattern!=="string" || pattern.length>200) invalid("Invalid match pattern");
  const start=pattern.startsWith("^"), end=pattern.endsWith("$");
  const body=pattern.slice(start?1:0,end?-1:undefined);
  const atoms:Atom[]=[];
  for(let i=0;i<body.length;i++){
    let atom=body[i];
    if(atom==="["){
      const close=body.indexOf("]",i+1);
      if(close===-1) invalid("Invalid character class");
      atom=body.slice(i,close+1);
      if(!/^\[\^?[\w .-]+\]$/u.test(atom)) invalid("Unsupported character class");
      i=close;
    } else if(/[\\(){}|*+?$^\]]/.test(atom)) invalid("Unsupported match pattern");
    const repeat=["*","+","?"].includes(body[i+1])?body[++i]:"";
    try { atoms.push({pattern:new RegExp(`^(?:${atom})$`,"u"),repeat}); } catch { invalid("Invalid match pattern"); }
  }
  return {start,end,atoms};
}
function matches(pattern:string, text:string, step:(n?:number)=>void) {
  const {start,end,atoms}=parsePattern(pattern);
  step(text.length+1);
  let previous=new Uint8Array(text.length+1).fill(start?0:1);
  previous[0]=1;
  for(const {pattern:single,repeat} of atoms){
    step(text.length+1);
    const next=new Uint8Array(text.length+1);
    const optional=repeat==="*"||repeat==="?";
    next[0]=optional?previous[0]:0;
    for(let j=1;j<=text.length;j++){
      const consume=previous[j-1] || ((repeat==="*"||repeat==="+") && next[j-1]);
      next[j]=Number(!!((optional&&previous[j])||(consume&&single.test(text[j-1]))));
    }
    previous=next;
  }
  return end?!!previous[text.length]:previous.includes(1);
}
export function validatePredicate(value:unknown):asserts value is Predicate {
  let count=0;
  function visit(p:unknown, depth:number) {
    if (++count>limits.predicateNodes||depth>limits.predicateDepth||!p||typeof p!=="object"||Array.isArray(p)) invalid("Invalid predicate or traversal limit");
    const node=p as Record<string,unknown>, keys=Object.keys(node);
    for(const op of ["all","any","not"]){
      if(!Object.hasOwn(node,op)) continue;
      if(keys.length!==1) invalid("Invalid predicate group");
      if(op==="not") visit(node[op],depth+1);
      else {
        const children=node[op];
        if(!Array.isArray(children)||!children.length||children.length>50) invalid("Invalid predicate children");
        for(const child of children) visit(child,depth+1);
      }
      return;
    }
    const {field,op,value:v}=node;
    if(typeof field!=="string"||!(fields.includes(field)||(field.startsWith("record.")&&allowedRecordPath(field.slice(7))))||
      typeof op!=="string"||!operators.has(op)||keys.some(k=>!["op","value","field"].includes(k))) invalid("Invalid predicate field or operator");
    const scalar=(x:unknown)=>x===null||typeof x==="boolean"||Number.isFinite(x)||(typeof x==="string"&&x.length<=2048);
    if(op==="exists"){if(v!==undefined&&typeof v!=="boolean") invalid("Expected a boolean");}
    else if(op==="in"){if(!Array.isArray(v)||v.length>100||!v.every(scalar)) invalid("Invalid predicate values");}
    else if(!scalar(v)) invalid("Invalid predicate value");
    if(op==="matches") parsePattern(v as string);
  }
  visit(value,1);
}
export function readField(item:Record<string,unknown>, path:string):unknown {
  if(path==="url.host"||path==="host"){ try{return new URL(String(item.url)).hostname;}catch{return undefined;} }
  let value:unknown=item;
  for(const part of path.split(".")) {
    if (!value||typeof value!=="object"||!Object.hasOwn(value,part)) return undefined;
    value=value[part];
  }
  return value instanceof Date?value.toISOString():value;
}
export function evaluatePredicate(predicate:Predicate, item:Record<string,unknown>, budget:number=limits.predicateSteps):boolean {
  const step=(n=1)=>{budget-=n;if(budget<0) invalid("Predicate budget exceeded");};
  function evaluate(p:Predicate):boolean {
    step();
    if("all" in p) return p.all.every(evaluate);
    if("any" in p) return p.any.some(evaluate);
    if("not" in p) return !evaluate(p.not);
    const actual=readField(item,p.field), v=p.value;
    if(p.op==="exists")return (actual!==undefined&&actual!==null)===(v!==false);
    if(actual===undefined)return false;
    switch(p.op){
      case "eq":return actual===v;
      case "ne":return actual!==v;
      case "in":return Array.isArray(v)&&v.includes(actual as never);
      case "contains":if(Array.isArray(actual)){step(actual.length);return actual.includes(v);}break;
      case "gt":case "gte":case "lt":case "lte":{
        if(typeof actual!=="number"||typeof v!=="number")return false;
        return p.op==="gt"?actual>v:p.op==="gte"?actual>=v:p.op==="lt"?actual<v:actual<=v;
      }
    }
    if(typeof actual!=="string"||typeof v!=="string")return false;
    step(actual.length);
    if(p.op==="matches")return matches(v,actual,step);
    if(p.op==="contains")return actual.includes(v);
    if(p.op==="starts_with")return actual.startsWith(v);
    if(p.op==="ends_with")return actual.endsWith(v);
    return false;
  }
  try{validatePredicate(predicate);return evaluate(predicate);}catch{console.warn("Recap predicate rejected");return false;}
}

export const fieldValue = readField;
