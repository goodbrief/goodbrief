import {safeFetch} from './ssrf.js';
import {ReadBudgetError} from './boundedReadDb.js';
import {StoryDeadlineError} from './storyExecution.js';
import {MetricWorkPendingError} from './metricProgress.js';
import {processingErrorDiagnostics,transportFailureCode} from './processingDiagnostics.js';

/** Keep every citation and distinct evidence text, but include identical web
 * search summaries only once. Works with existing retry checkpoints unchanged.
 * text_ref points to the evidence ID carrying that shared excerpt. */
export function storyEvidenceContext(evidence:Array<{id:string;title:string;url:string;text:string;article_id?:string}>,limit:number):string {
  const seen = new Map<string,string>();
  const texts:Array<{index:number;text:string}> = [];
  const records:Array<{id:string;title:string;url:string;article_id?:string;text?:string;text_ref?:string}> = evidence.map((e,index) => {
    const shared = seen.get(e.text);
    const record = {id:e.id,title:e.title.slice(0,300),url:e.url.slice(0,2000),
      ...(e.article_id ? {article_id:e.article_id} : {}),
      ...(shared ? {text_ref:shared} : {text:''})};
    if (!shared) { seen.set(e.text,e.id); texts.push({index,text:e.text}); }
    return record;
  });
  let remaining = limit - Buffer.byteLength(JSON.stringify(records));
  if (remaining < 0) throw new Error('Research evidence metadata exceeds context budget');
  texts.forEach(({index,text},position) => {
    const allowance = Math.floor(remaining / (texts.length-position));
    const size = (s:string) => Buffer.byteLength(JSON.stringify(s))-2;
    let low=0,high=text.length;
    while(low<high) { const mid=Math.ceil((low+high)/2); if(size(text.slice(0,mid))<=allowance)low=mid;else high=mid-1; }
    records[index].text=text.slice(0,low);
    remaining-=size(records[index].text!);
  });
  return JSON.stringify(records);
}

type Source={url:string;title?:string;supportText?:string};
export const isGroundingRedirect=(url:string)=>{
  try {const u=new URL(url);return u.protocol==='https:'&&u.hostname==='vertexaisearch.cloud.google.com'&&u.pathname.startsWith('/grounding-api-redirect/');}
  catch{return false;}
};

/** Resolve provider citations, not arbitrary model-supplied URLs. Every redirect
 * and DNS destination is checked by the shared SSRF-safe transport. No body is
 * retained. An unavailable publisher keeps its original grounded citation. */
export async function directStorySources(sources:Source[],signal?:AbortSignal,limit=8):Promise<Source[]> {
  return Promise.all(sources.slice(0,limit).map(async source=>{
    if(!isGroundingRedirect(source.url))return source;
    for(const method of ['HEAD','GET']) {
      signal?.throwIfAborted();
      try {
        const response=await safeFetch(source.url,{method,signal,timeoutMs:4000,maxBytes:65536});
        await response.body?.cancel();
        if(response.ok&&!isGroundingRedirect(response.url))return {...source,url:response.url};
      }catch {signal?.throwIfAborted();}
    }
    return source;
  }));
}

export function canonicalEvidenceUrl(raw:string):string {
  let url:URL;
  try {url=new URL(raw);} catch {throw new Error('Report contains an unverified source link');}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('Report contains an unverified source link');
  return url.href.replace(/\(/g,'%28').replace(/\)/g,'%29');
}

/** Models cite short evidence IDs; only the server supplies final URLs. */
export function materializeStoryCitations<T extends { report?: string; understanding?: string; evidence_ids?: string[] }>(result:T,evidence:Array<{id:string;url:string}>) {
  if(!result||!Array.isArray(result.evidence_ids))throw new Error('Invalid research response');
  const selected=new Set(result.evidence_ids);
  const urls=new Map(evidence.map(e=>[e.id,canonicalEvidenceUrl(e.url)]));
  const expand=(text:unknown)=>{
    if(typeof text!=='string')throw new Error('Invalid research response');
    const expanded=text.replace(/\[([^\]\n]+)\]\(evidence:([^)]*)\)/g,(_match,label:string,group:string)=>{
      // Models sometimes group several IDs in one Markdown destination. Expand
      // each selected source; never leave a non-HTTP destination unnoticed.
      const ids=[...new Set(group.split(/\s*[,;]\s*/).map(token=>{
        const match=/^(?:evidence:)?([A-Za-z][A-Za-z0-9_-]*)$/.exec(token.trim());
        if(!match||!selected.has(match[1])||!urls.has(match[1]))throw new Error('Research cited unknown evidence');
        return match[1];
      }))];
      return ids.map((id,index)=>`[${label}${index?' — supporting source '+(index+1):''}](${urls.get(id)})`).join(' ');
    });
    if(/evidence\s*:/i.test(expanded))throw new Error('Report contains an unverified source link');
    return expanded;
  };
  return {...result,report:expand(result.report),understanding:expand(result.understanding)};
}

const validationErrors:Record<string,string>={
  'Invalid research response':'response_schema',
  'Research response too large':'response_size',
  'Research cited unknown evidence':'unknown_citation',
  'Material update has no evidence':'missing_evidence',
  'Completed research has no selected evidence':'missing_evidence',
  'Empty research response':'empty_response',
  'Research report needs inline source links':'missing_citation',
  'Report contains an unverified source link':'unverified_citation',
  'Report contains disallowed HTML':'disallowed_html',
};
export function storyFailureCode(error:unknown):string {
  if(error instanceof Error&&error.name==='MetricIncompleteError')return 'tracker_incomplete';
  if(error instanceof Error&&error.message==='Research generation reached its output limit')return 'response_truncated';
  if(error instanceof MetricWorkPendingError)return 'tracker_checkpoint';
  if(error instanceof StoryDeadlineError)return `${error.kind}_timeout`;
  if(error instanceof ReadBudgetError)return `database_${error.kind}`;
  const transport=transportFailureCode(error);
  if(transport)return /TIMEOUT|ETIMEDOUT/.test(transport)?'transport_timeout':'transport_error';
  const diagnostic=processingErrorDiagnostics(error);
  if(diagnostic.httpStatus)return `provider_${diagnostic.httpStatus}`;
  if(error instanceof SyntaxError)return 'response_json';
  const e=error as {name?:string;message?:string;code?:string};
  if(e?.name==='TimeoutError'||e?.name==='AbortError')return 'timeout';
  if(e?.message&&validationErrors[e.message])return validationErrors[e.message];
  if(e?.message==='External research returned no cited evidence')return 'search_no_evidence';
  if(e?.message==='Research incomplete; required checks could not be verified')return 'research_incomplete';
  if(e?.message==='Invalid milestone evidence')return 'milestone_schema';
  if(typeof e?.code==='string'&&/^[0-9A-Z]{5}$/.test(e.code))return `database_${e.code}`;
  return 'research_failed';
}
export function repairableStoryResponse(error:unknown):boolean {
  return error instanceof SyntaxError||Boolean(validationErrors[(error as Error)?.message]);
}

/** User action is required; another identical paid request cannot repair a key. */
export function retryableStoryFailure(error:unknown):boolean {
  if([401,402,403,404].includes(processingErrorDiagnostics(error).httpStatus||0))return false;
  const e=error as {name?:string;message?:string};
  return !(/KeyRequiredError$/.test(e?.name||'') || /API_KEY_INVALID|invalid.{0,20}api.{0,10}key|\b401\b|\b402\b|spend.?cap/i.test(e?.message||''));
}
