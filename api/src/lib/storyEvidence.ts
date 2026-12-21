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

export function trimAutolinkUrl(raw:string):string {
  let value=raw.replace(/[.,;:!?'"`]+$/,'');
  while(value.endsWith(')')&&(value.match(/\)/g)?.length||0)>(value.match(/\(/g)?.length||0))value=value.slice(0,-1);
  while(value.endsWith(']')&&(value.match(/\]/g)?.length||0)>(value.match(/\[/g)?.length||0))value=value.slice(0,-1);
  return value.replace(/[.,;:!?'"`]+$/,'');
}

export interface CitationEvidence {
  id: string;
  url: string;
  title?: string;
  article_id?: string;
}

export interface CitationNormalizationStats {
  evidence_id: number;
  raw_url_exact: number;
  raw_url_normalized: number;
  grounding_publisher: number;
  library_relative: number;
  reference_inlined: number;
  autolink_mapped: number;
  bare_url_mapped: number;
  dropped_unmatched: number;
  dropped_unknown_evidence: number;
  dropped_unsafe_scheme: number;
  neutralized_bare_url: number;
  neutralized_bare_www: number;
  neutralized_evidence_text: number;
}

export interface ValidationOperatorDiagnostics {
  offending_links?: string[];
  draft_snippet?: string;
  citation_normalization?: Partial<CitationNormalizationStats>;
}

const TRACKING_PARAMS=new Set([
  'gclid','gbraid','wbraid','dclid',
  'fbclid','igshid',
  'mc_cid','mc_eid',
  'msclkid','yclid','ttclid','twclid','li_fat_id',
  'mkt_tok','oly_enc_id','oly_anon_id','_hsenc','_hsmi','hsctatracking',
  'vero_id','rb_clickid','s_cid','ref_src','ref_url',
]);
const DOMAIN_RE=/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const UNSAFE_SCHEME_RE=/^(?:javascript|data|vbscript|file|blob|about):/i;
const SCHEME_RE=/^([a-z][a-z0-9+.-]*):/i;
const REF_DEF_RE=/(^|\r?\n)((?:[ \t>*+-]|\d+[.)])*)\[([^\]\r\n]+)\]:[ \t]*(?:\r?\n[ \t]*)?(<[^>\r\n]*>|[^\s]+)(?:(?:[ \t]+|\r?\n[ \t]+)(?:"(?:\\.|[^"\r\n])*"|'(?:\\.|[^'\r\n])*'|\((?:\\.|[^)\r\n])*\)))?[ \t]*(?=$|\r?\n)/g;
const ANGLE_AUTOLINK_RE=/<([a-z][a-z0-9+.-]*:[^\s<>]*|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>/gi;
const RAW_HTML_RE=/<(?:\/?[a-z][a-z0-9-]*(?:[\s/][^>]*)?>|!--[\s\S]*?(?:-->|$)|!\[CDATA\[[\s\S]*?(?:\]\]>|$)|!doctype\b[^>]*>|\?[\s\S]*?(?:\?>|$))/gi;
const BARE_URL_RE=/https?:\/\/[^\s<>]+/gi;
const BARE_WWW_RE=/(?<![\w@/:.-])www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s<>]*)?/gi;

function isTrackingParam(name:string):boolean {
  const lower=name.toLowerCase();
  return lower.startsWith('utm_')||TRACKING_PARAMS.has(lower);
}

function normalizeDomain(host:string):string {
  return host.trim().toLowerCase().replace(/^www\.(?=[^.]+\.)/,'');
}

function extractTitleDomain(title?:string):string|null {
  if(!title)return null;
  const trimmed=title.trim();
  if(!trimmed||/\s/.test(trimmed))return null;
  let host=trimmed;
  if(/^https?:\/\//i.test(host)) {
    try {
      const u=new URL(host);
      if(u.pathname!=='/'||u.search||u.hash||u.username||u.password)return null;
      host=u.hostname;
    } catch {return null;}
  }
  if(!DOMAIN_RE.test(host))return null;
  const normalized=normalizeDomain(host);
  return normalized==='vertexaisearch.cloud.google.com'?null:normalized;
}

/** Normalize an HTTP(S) URL for comparison across scheme, host case, default
 * ports, trailing path slashes, fragments, tracking params and param order. */
export function normalizeComparableUrl(raw:string):string|null {
  let url:URL;
  try {url=new URL(raw.trim());} catch {return null;}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return null;
  const host=url.hostname.toLowerCase();
  const port=url.port;
  const path=url.pathname.replace(/%28/gi,'(').replace(/%29/gi,')').replace(/\/+$/,'')||'/';
  const kept:Array<[string,string]>=[];
  for(const [k,v] of url.searchParams.entries()) {
    if(!isTrackingParam(k))kept.push([k,v]);
  }
  kept.sort((a,b)=>a[0].localeCompare(b[0])||a[1].localeCompare(b[1]));
  const query=kept.length?`?${new URLSearchParams(kept).toString()}`:'';
  return `${host}${port?':'+port:''}${path}${query}`;
}

function extractLibraryArticleId(raw:string):string|null {
  const trimmed=raw.trim();
  if(!trimmed.startsWith('/?'))return null;
  let url:URL;
  try {url=new URL(trimmed,'https://library.invalid');} catch {return null;}
  if(url.pathname!=='/')return null;
  const kept:Array<[string,string]>=[];
  for(const [k,v] of url.searchParams.entries()) {
    if(!isTrackingParam(k))kept.push([k,v]);
  }
  if(kept.length!==1||kept[0][0]!=='article'||!kept[0][1])return null;
  return kept[0][1];
}

function neutralizeUrlText(raw:string):string {
  return raw
    .replace(/https?:\/\/(?:[^/@\s]+@)?(?:www\.(?=[^/\s?#:]*\.))?/gi,'')
    .replace(/(?<![\w@/:.-])www\.(?=[a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi,'');
}

function isMarkdownTitle(s:string):boolean {
  return /^(?:"(?:\\.|[^"\r\n])*"|'(?:\\.|[^'\r\n])*'|\((?:\\.|[^)\r\n])*\))$/.test(s);
}

function parseInlineDestination(rawInside:string):string|null {
  const s=rawInside.trim();
  if(!s)return null;
  if(s.startsWith('<')) {
    const close=s.indexOf('>');
    if(close<0)return null;
    const dest=s.slice(1,close).trim();
    const rest=s.slice(close+1).trim();
    return !rest||isMarkdownTitle(rest)?dest:null;
  }
  if(/^evidence\s*:/i.test(s)) {
    return s.replace(/\s+(?:"(?:\\.|[^"\r\n])*"|'(?:\\.|[^'\r\n])*')$/,'').trim();
  }
  let i=0,depth=0;
  while(i<s.length) {
    const ch=s[i];
    if(ch==='\\'&&i+1<s.length){i+=2;continue;}
    if(ch==='('){depth++;i++;continue;}
    if(ch===')'){if(depth>0){depth--;i++;continue;}break;}
    if(/\s/.test(ch)&&depth===0)break;
    i++;
  }
  const dest=s.slice(0,i);
  const rest=s.slice(i).trim();
  return !rest||isMarkdownTitle(rest)?dest:null;
}

function scanInlineLinks(text:string,onLink:(isImage:boolean,label:string,rawInside:string)=>string):string {
  let out='';
  let i=0;
  while(i<text.length) {
    const isImage=text[i]==='!'&&text[i+1]==='[';
    if(!isImage&&text[i]!=='['){out+=text[i++];continue;}
    const openBracket=isImage?i+1:i;
    let j=openBracket+1,bracketDepth=1,valid=true;
    while(j<text.length&&bracketDepth>0) {
      if(text[j]==='\\'&&j+1<text.length){j+=2;continue;}
      if(text[j]==='\n'&&text[j+1]==='\n'){valid=false;break;}
      if(text[j]==='[')bracketDepth++;
      else if(text[j]===']')bracketDepth--;
      j++;
    }
    if(!valid||bracketDepth!==0||text[j]!=='('){out+=text[i++];continue;}
    const label=text.slice(openBracket+1,j-1);
    let k=j+1,parenDepth=1,inAngle=false;
    let quote:'"'|"'"|null=null;
    while(k<text.length&&parenDepth>0) {
      const ch=text[k];
      if(ch==='\\'&&k+1<text.length){k+=2;continue;}
      if(ch==='\n'&&text[k+1]==='\n'){valid=false;break;}
      if(quote){if(ch===quote)quote=null;k++;continue;}
      if(inAngle){if(ch==='>')inAngle=false;k++;continue;}
      if(ch==='<'&&k===j+1){inAngle=true;k++;continue;}
      if((ch==='"'||ch==="'")&&k>j+1&&/\s/.test(text[k-1])){quote=ch;k++;continue;}
      if(ch==='(')parenDepth++;
      else if(ch===')')parenDepth--;
      k++;
    }
    if(!valid||parenDepth!==0){out+=text[i++];continue;}
    out+=onLink(isImage,label,text.slice(j+1,k-1));
    i=k;
  }
  return out;
}

function normalizeRefLabel(label:string):string {
  return label.trim().replace(/\s+/g,' ').toLowerCase();
}

function escapeRegExp(value:string):string {
  return value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
}

function neutralizeEvidenceProse(text:string,onNeutralized?:()=>void):string {
  let out=text.replace(/\s*\(\s*evidence\s*:\s*[A-Za-z][A-Za-z0-9_-]*(?:\s*[,;]\s*(?:evidence\s*:\s*)?[A-Za-z][A-Za-z0-9_-]*)*\s*\)/gi,()=>{
    onNeutralized?.();
    return '';
  });
  out=out.replace(/\bevidence:([A-Za-z][A-Za-z0-9_-]*)/gi,(_m,id:string)=>{
    onNeutralized?.();
    return id;
  });
  out=out.replace(/\b(evidence)\s*:([ \t]*)/gi,(_m,word:string,space:string,offset:number,full:string)=>{
    onNeutralized?.();
    const after=full.slice(offset+_m.length);
    if(!after||/^[*_\r\n]/.test(after))return `${word}${space}`;
    return `${word} —${space||' '}`;
  });
  return out;
}

/** Sanitize a link destination for operator-only validation diagnostics: keep
 * only scheme/host/path (strip credentials, query strings, fragments and
 * data payloads), bounded to 200 characters. */
export function sanitizeDiagnosticLink(raw:string):string|null {
  const trimmed=raw.trim();
  if(!trimmed)return null;
  if(/^https?:\/\//i.test(trimmed)) {
    try {
      const u=new URL(trimmed);
      return `${u.protocol}//${u.host}${u.pathname}`.slice(0,200);
    } catch {return null;}
  }
  if(/^www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+/i.test(trimmed)) {
    const clean=trimmed.split(/[?#\s]/)[0];
    return `https://${clean}`.slice(0,200);
  }
  if(trimmed.startsWith('/?article=')) {
    return '/?article=[id]';
  }
  const scheme=SCHEME_RE.exec(trimmed)?.[1]?.toLowerCase();
  if(!scheme)return null;
  if(scheme==='data') {
    const media=trimmed.slice(5).split(/[,;?#\s]/)[0].slice(0,60);
    return `data:${media||'unknown'}`.slice(0,200);
  }
  if(scheme==='mailto') {
    const host=trimmed.slice(7).split(/[?#\s]/)[0].split('@')[1]||'redacted';
    return `mailto:[redacted]@${host}`.slice(0,200);
  }
  if(scheme==='evidence') {
    return trimmed.split(/[?#]/)[0].slice(0,80);
  }
  return trimmed.split(/[?#]/)[0].slice(0,200);
}

function addDiagnosticLink(list:string[],raw:string):void {
  if(list.length>=5)return;
  const sanitized=sanitizeDiagnosticLink(raw);
  if(sanitized&&!list.includes(sanitized))list.push(sanitized);
}

/** Build bounded, sanitized operator-only diagnostics when a report draft fails
 * validation. Never include provider payloads, query strings or credentials. */
export function collectValidationDiagnostics(
  draft:unknown,
  error:unknown,
  droppedLinks:string[]=[],
  normStats?:Partial<CitationNormalizationStats>,
):ValidationOperatorDiagnostics|null {
  if(error instanceof SyntaxError)return null;
  const links:string[]=[];
  for(const link of droppedLinks)addDiagnosticLink(links,link);
  const obj=draft&&typeof draft==='object'?draft as {report?:unknown;understanding?:unknown}:null;
  const texts=[obj?.report,obj?.understanding].filter((t):t is string=>typeof t==='string');
  for(const text of texts) {
    scanInlineLinks(text,(_img,_label,rawInside)=>{
      const dest=parseInlineDestination(rawInside)??rawInside.trim();
      addDiagnosticLink(links,dest);
      return '';
    });
    for(const m of text.matchAll(ANGLE_AUTOLINK_RE))addDiagnosticLink(links,m[1]);
    for(const m of text.matchAll(BARE_URL_RE))addDiagnosticLink(links,trimAutolinkUrl(m[0]));
  }
  const rawSnippet=texts.find(t=>t.trim())||'';
  const snippet=rawSnippet
    ? rawSnippet
        .replace(/\]\(([^)\n]*)\)/g,(_m,dest:string)=>`](${sanitizeDiagnosticLink(parseInlineDestination(dest)??dest.trim())||'link'})`)
        .replace(ANGLE_AUTOLINK_RE,(_m,target:string)=>sanitizeDiagnosticLink(target)||'[link]')
        .replace(BARE_URL_RE,m=>sanitizeDiagnosticLink(trimAutolinkUrl(m))||'[url]')
        .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,'[email]')
        .replace(/\bdata:[^\s)\]>]*/gi,'data:[redacted]')
        .replace(/\s+/g,' ')
        .trim()
        .slice(0,240)
    : undefined;
  const out:ValidationOperatorDiagnostics={};
  if(links.length)out.offending_links=links;
  if(snippet)out.draft_snippet=snippet;
  if(normStats&&Object.keys(normStats).length)out.citation_normalization=normStats;
  return Object.keys(out).length?out:null;
}

/** Models cite short evidence IDs (or raw URLs pointing to selected evidence);
 * only the server supplies final URLs. Normalises valid citations to canonical
 * selected evidence URLs and downgrades unmatched/unsafe links to plain text. */
export function normalizeStoryCitations<T extends { report?: string; understanding?: string; evidence_ids?: string[] }>(
  result:T,
  evidence:CitationEvidence[],
):{ result:T & { report:string; understanding:string }; stats:Partial<CitationNormalizationStats>; droppedLinks:string[] } {
  if(!result||!Array.isArray(result.evidence_ids))throw new Error('Invalid research response');
  const selectedIds=new Set(result.evidence_ids);
  const selectedById=new Map<string,{url:string;title?:string}>();
  const selectedByNormalized=new Map<string,{url:string;title?:string}>();
  const selectedByArticleId=new Map<string,{url:string;title?:string}>();
  const groundingByHost=new Map<string,{url:string;title?:string}|null>();

  for(const e of evidence) {
    const canonical=canonicalEvidenceUrl(e.url);
    if(!selectedIds.has(e.id))continue;
    const entry={url:canonical,title:e.title};
    selectedById.set(e.id,entry);
    const norm=normalizeComparableUrl(canonical);
    if(norm&&!selectedByNormalized.has(norm))selectedByNormalized.set(norm,entry);
    const artId=e.article_id||(()=>{
      try {
        const u=new URL(canonical);
        return u.pathname==='/'&&[...u.searchParams.keys()].length===1?u.searchParams.get('article'):null;
      } catch {return null;}
    })();
    if(artId&&!selectedByArticleId.has(artId))selectedByArticleId.set(artId,entry);
    if(isGroundingRedirect(canonical)) {
      const host=extractTitleDomain(e.title);
      if(host)groundingByHost.set(host,groundingByHost.has(host)?null:entry);
    }
  }

  const counts:CitationNormalizationStats={
    evidence_id:0,raw_url_exact:0,raw_url_normalized:0,grounding_publisher:0,library_relative:0,
    reference_inlined:0,autolink_mapped:0,bare_url_mapped:0,
    dropped_unmatched:0,dropped_unknown_evidence:0,dropped_unsafe_scheme:0,
    neutralized_bare_url:0,neutralized_bare_www:0,neutralized_evidence_text:0,
  };
  const droppedLinks:string[]=[];

  type Resolved={ entries:Array<{url:string;title?:string}>; kind:'evidence'|'url' };
  const resolveDestination=(rawDest:string,countDrop=true):Resolved|null=>{
    const dest=rawDest.trim();
    if(!dest)return null;
    if(/^evidence\s*:/i.test(dest)) {
      const resolved:Array<{url:string;title?:string}>=[];
      const seen=new Set<string>();
      let unknown=false;
      for(const token of dest.split(/\s*[,;]\s*/)) {
        const match=/^(?:evidence\s*:\s*)?([A-Za-z][A-Za-z0-9_-]*)$/i.exec(token.trim());
        const entry=match?selectedById.get(match[1]):undefined;
        if(entry) {
          if(!seen.has(entry.url)){seen.add(entry.url);resolved.push(entry);}
        } else {
          unknown=true;
          if(token.trim())addDiagnosticLink(droppedLinks,token.trim());
        }
      }
      if(resolved.length) {
        counts.evidence_id++;
        if(unknown)counts.dropped_unknown_evidence++;
        return {entries:resolved,kind:'evidence'};
      }
      if(countDrop)counts.dropped_unknown_evidence++;
      addDiagnosticLink(droppedLinks,dest);
      return null;
    }
    if(UNSAFE_SCHEME_RE.test(dest)) {
      if(countDrop)counts.dropped_unsafe_scheme++;
      addDiagnosticLink(droppedLinks,dest);
      return null;
    }
    if(dest.startsWith('/?')) {
      const artId=extractLibraryArticleId(dest);
      const entry=artId?selectedByArticleId.get(artId):undefined;
      if(entry){counts.library_relative++;return {entries:[entry],kind:'url'};}
      if(countDrop)counts.dropped_unmatched++;
      addDiagnosticLink(droppedLinks,dest);
      return null;
    }
    const candidate=/^www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s<>]*)?$/i.test(dest)?`https://${dest}`:dest;
    const norm=normalizeComparableUrl(candidate);
    if(norm) {
      const exact=selectedByNormalized.get(norm);
      if(exact) {
        if(candidate===exact.url)counts.raw_url_exact++;
        else counts.raw_url_normalized++;
        return {entries:[exact],kind:'url'};
      }
      if(!isGroundingRedirect(candidate)) {
        try {
          const host=normalizeDomain(new URL(candidate).hostname);
          const grounding=groundingByHost.get(host);
          if(grounding){counts.grounding_publisher++;return {entries:[grounding],kind:'url'};}
        } catch { /* ignore */ }
      }
    }
    if(countDrop)counts.dropped_unmatched++;
    addDiagnosticLink(droppedLinks,dest);
    return null;
  };

  const displayLabelFor=(entry:{url:string;title?:string}):string=>{
    if(isGroundingRedirect(entry.url)&&entry.title&&!isGroundingRedirect(entry.title)) {
      return neutralizeUrlText(entry.title.trim())||'Source';
    }
    return neutralizeUrlText(entry.url)||'Source';
  };

  const formatLinks=(label:string,entries:Array<{url:string;title?:string}>):string=>{
    // Strip any nested inline links/images and neutralize unverified bare URLs/evidence: in the label.
    const stripped=scanInlineLinks(label,(_img,inner)=>inner);
    const cleaned=neutralizeEvidenceProse(
      stripped
        .replace(BARE_URL_RE,m=>{
          const c=trimAutolinkUrl(m);
          return selectedByNormalized.get(normalizeComparableUrl(c)||'')?.url===c?m:`${neutralizeUrlText(c)}${m.slice(c.length)}`;
        })
        .replace(BARE_WWW_RE,m=>{
          const c=trimAutolinkUrl(m);
          const exact=selectedByNormalized.get(normalizeComparableUrl(`https://${c}`)||'');
          return exact&&(exact.url===`https://${c}`||exact.url===`http://${c}`)?m:`${c.replace(/^www\./i,'')}${m.slice(c.length)}`;
        }),
    ).trim();
    const baseLabel=cleaned||displayLabelFor(entries[0]);
    return entries.map((entry,index)=>`[${baseLabel}${index?' — supporting source '+(index+1):''}](${entry.url})`).join(' ');
  };

  const normalizeField=(text:unknown):string=>{
    if(typeof text!=='string')throw new Error('Invalid research response');
    let tokenPrefix='\uE000GBTOK';
    while(text.includes(tokenPrefix))tokenPrefix+='_';
    const tokens:string[]=[];
    const stash=(value:string)=>{
      const id=tokens.length;
      tokens.push(value);
      return `${tokenPrefix}${id}\uE001`;
    };
    const restore=(s:string)=>s.replace(new RegExp(`${escapeRegExp(tokenPrefix)}(\\d+)\uE001`,'g'),(_m,i:string)=>tokens[Number(i)]??'');

    // Pass 1: Reference-style link definitions & single-token footnote definitions.
    const matchedRefs=new Map<string,{label:string;entries:Array<{url:string;title?:string}>;lead:string;prefix:string;token:string}>();
    const unmatchedRefs=new Set<string>();
    const defTokens:Array<{key:string;token:string}>=[];

    let work=text.replace(REF_DEF_RE,(_full,lead:string,prefix:string,label:string,rawDest:string)=>{
      const dest=rawDest.startsWith('<')&&rawDest.endsWith('>')?rawDest.slice(1,-1):rawDest;
      // Preserve single-word non-URL footnote prose without link-definition syntax.
      if(label.startsWith('^')&&!SCHEME_RE.test(dest)&&!/^www\./i.test(dest)&&!dest.startsWith('/?')) {
        return `${lead}${prefix}${label}: ${dest}`;
      }
      const key=normalizeRefLabel(label);
      const resolved=resolveDestination(dest);
      if(resolved) {
        const token=stash('');
        if(!matchedRefs.has(key))matchedRefs.set(key,{label,entries:resolved.entries,lead,prefix,token});
        defTokens.push({key,token});
        return token;
      }
      unmatchedRefs.add(key);
      return '';
    });

    // Pass 2: Inline Markdown links and images.
    work=scanInlineLinks(work,(_isImage,label,rawInside)=>{
      const dest=parseInlineDestination(rawInside);
      const resolved=dest?resolveDestination(dest):null;
      if(resolved)return stash(formatLinks(label,resolved.entries));
      if(!dest&&rawInside.trim()) {
        counts.dropped_unmatched++;
        addDiagnosticLink(droppedLinks,rawInside.trim());
      }
      return label;
    });

    // Pass 3: Reference-style link usages (full [text][ref], collapsed [ref][], shortcut [ref]).
    if(matchedRefs.size||unmatchedRefs.size) {
      const usedRefs=new Set<string>();
      // Full and collapsed: [text][ref] or [ref][]
      work=work.replace(/!?\[([^\]\r\n]+)\]\[([^\]\r\n]*)\]/g,(match,textPart:string,refPart:string)=>{
        const key=normalizeRefLabel(refPart||textPart);
        const matched=matchedRefs.get(key);
        if(matched) {
          usedRefs.add(key);
          counts.reference_inlined++;
          return stash(formatLinks(textPart,matched.entries));
        }
        if(unmatchedRefs.has(key))return textPart;
        return match;
      });
      // Shortcut: [ref] not preceded by ] and not followed by ( or [
      work=work.replace(/(?<!\])!?\[([^\]\r\n]+)\](?![([])/g,(match,refPart:string)=>{
        const key=normalizeRefLabel(refPart);
        const matched=matchedRefs.get(key);
        if(matched) {
          usedRefs.add(key);
          counts.reference_inlined++;
          return stash(formatLinks(refPart,matched.entries));
        }
        if(unmatchedRefs.has(key))return refPart.startsWith('^')?'':refPart;
        return match;
      });
      for(const {key,token} of defTokens) {
        const idx=Number(token.slice(tokenPrefix.length,-1));
        const matched=matchedRefs.get(key);
        if(matched&&!usedRefs.has(key)) {
          counts.reference_inlined++;
          tokens[idx]=`${matched.lead}${matched.prefix}${formatLinks(matched.label,matched.entries)}`;
          usedRefs.add(key);
        }
      }
    }

    // Pass 4: CommonMark angle-bracket autolinks (before HTML protection).
    work=work.replace(ANGLE_AUTOLINK_RE,(_match,target:string)=>{
      const resolved=resolveDestination(target);
      if(resolved) {
        counts.autolink_mapped++;
        return stash(formatLinks(displayLabelFor(resolved.entries[0]),resolved.entries));
      }
      if(/^https?:\/\//i.test(target))return neutralizeUrlText(target);
      if(/^mailto:/i.test(target))return target.slice(7).replace(/@/g,' (at) ');
      if(/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(target))return target.replace(/@/g,' (at) ');
      return neutralizeUrlText(target);
    });

    // Protect raw HTML untouched so validateResearchMarkdown still rejects it.
    work=work.replace(RAW_HTML_RE,match=>stash(match));

    // Pass 5: Bare HTTP(S) URLs in prose.
    work=work.replace(BARE_URL_RE,match=>{
      const candidate=trimAutolinkUrl(match);
      const trailing=match.slice(candidate.length);
      const resolved=resolveDestination(candidate,false);
      if(resolved) {
        counts.bare_url_mapped++;
        return `${stash(formatLinks(displayLabelFor(resolved.entries[0]),resolved.entries))}${trailing}`;
      }
      counts.neutralized_bare_url++;
      return `${neutralizeUrlText(candidate)}${trailing}`;
    });

    // Pass 6: Bare GFM www. domain mentions in prose.
    work=work.replace(BARE_WWW_RE,match=>{
      const candidate=trimAutolinkUrl(match);
      const trailing=match.slice(candidate.length);
      const resolved=resolveDestination(`https://${candidate}`,false);
      if(resolved) {
        counts.bare_url_mapped++;
        return `${stash(formatLinks(candidate.replace(/^www\./i,''),resolved.entries))}${trailing}`;
      }
      counts.neutralized_bare_www++;
      return `${candidate.replace(/^www\./i,'')}${trailing}`;
    });

    // Pass 7: Leftover evidence: text in prose.
    work=neutralizeEvidenceProse(work,()=>{counts.neutralized_evidence_text++;});

    // Pass 8: Restore verified links and untouched HTML tags.
    return restore(work);
  };

  const normalized={...result,report:normalizeField(result.report),understanding:normalizeField(result.understanding)};
  const stats:Partial<CitationNormalizationStats>={};
  for(const [k,v] of Object.entries(counts) as Array<[keyof CitationNormalizationStats,number]>) {
    if(v>0)stats[k]=v;
  }
  return {result:normalized,stats,droppedLinks};
}

/** Models cite short evidence IDs; only the server supplies final URLs. */
export function materializeStoryCitations<T extends { report?: string; understanding?: string; evidence_ids?: string[] }>(result:T,evidence:CitationEvidence[]) {
  return normalizeStoryCitations(result,evidence).result;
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

/** Provider HTTP 429 / rate-limit errors always classify as quota, even when
 * provider text mentions billing or plan details. */
export function isProviderRateLimitError(error:unknown):boolean {
  if(processingErrorDiagnostics(error).httpStatus===429)return true;
  return error instanceof Error&&error.name==='LLMRateLimitError';
}

/** Input passed to SQL source_health_reason($1). Ensures provider HTTP 429 maps
 * to 'quota' rather than 'credentials' when provider detail mentions billing. */
export function storyHealthReasonInput(error:unknown):string {
  if(isProviderRateLimitError(error))return 'HTTP 429 quota rate limit';
  return String(error);
}

/** User action is required; another identical paid request cannot repair a key. */
export function retryableStoryFailure(error:unknown):boolean {
  if(isProviderRateLimitError(error))return true;
  if([401,402,403,404].includes(processingErrorDiagnostics(error).httpStatus||0))return false;
  const e=error as {name?:string;message?:string};
  return !(/KeyRequiredError$/.test(e?.name||'') || /API_KEY_INVALID|invalid.{0,20}api.{0,10}key|\b401\b|\b402\b|spend.?cap/i.test(e?.message||''));
}
