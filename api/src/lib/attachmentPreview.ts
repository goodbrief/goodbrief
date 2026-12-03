import { createHash } from "node:crypto";
import { queryOne } from "./db.js";
import { headlineParts } from "./articleSearch.js";
import { publicAppOrigin } from "./publicOrigins.js";

export type AttachmentDocument = {
  id:string; article_id:string; file_name:string; mime_type:string;
  extracted_text:string; indexing_status:string; text_layout_version?:number; ocr_status?:string;
};
export type AttachmentLocation = { offset:number; revision:string; page:number|null };
const escapeRegex=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
export const textRevision=(file:AttachmentDocument)=>createHash("sha256")
  .update(`${file.text_layout_version||0}\n${file.mime_type}\n${file.extracted_text}`).digest("hex").slice(0,20);
const isPresentation=(mime:string)=>mime==="application/vnd.openxmlformats-officedocument.presentationml.presentation";
const pageAt=(file:AttachmentDocument,offset:number)=>(file.mime_type==="application/pdf"||isPresentation(file.mime_type)) && file.text_layout_version===1
  ? file.extracted_text.slice(0,offset).split("\f").length : null;

/** Find the actual snippet before falling back to a highlighted word. Offsets
 * are UTF-16 code units into the stored text, revision-bound, never byte offsets.
 * SQL highlighting supplies inflected forms, so this also handles FTS stemming. */
export function locateAttachmentMatch(file:AttachmentDocument,headline:string):AttachmentLocation|null {
  const parts=headlineParts(headline), words=parts.filter(p=>p.match && p.text.trim()).map(p=>p.text);
  if(!words.length) return null;
  const text=file.extracted_text;
  const fragments=parts.map(p=>p.text).join("").split(" ... ").sort((a,b)=>b.length-a.length);
  for(const fragment of fragments) {
    const tokens=fragment.trim().split(/\s+/).filter(Boolean);
    if(tokens.length<2 || fragment.length>4000) continue;
    const found=new RegExp(tokens.map(escapeRegex).join("\\s+"),"iu").exec(text);
    if(!found) continue;
    const word=words.map(w=>new RegExp(escapeRegex(w),"iu").exec(found[0])).find(Boolean);
    if(word) {const offset=found.index+word.index;return {offset,revision:textRevision(file),page:pageAt(file,offset)};}
  }
  for(const word of words) {
    if(word.length>500) continue;
    const found=new RegExp(`(^|[^\\p{L}\\p{N}_])(${escapeRegex(word)})(?=$|[^\\p{L}\\p{N}_])`,"iu").exec(text);
    if(found) {const offset=found.index+found[1].length;return {offset,revision:textRevision(file),page:pageAt(file,offset)};}
  }
  return null; // filename-only hit, not a fabricated text/page location
}

export function attachmentUrl(article:string,id:string,query="",location?:AttachmentLocation|null) {
  const params=new URLSearchParams({article,articleTab:"files",file:id});
  if(query) params.set("fileQuery",query);
  if(location) {params.set("fileOffset",String(location.offset));params.set("fileRevision",location.revision);}
  return `${publicAppOrigin()}/?${params}`;
}

export function attachmentEvidence(row:Record<string, unknown> & { attachment_id?: string; article_id?: string },query:string) {
  if(!row.attachment_id) return {};
  // Resolve exact offsets only when opening one file. Bulk search must not copy
  // megabytes of text per match into Node merely to build a deep link.
  return {preview_url:attachmentUrl(row.article_id,row.attachment_id,query),attachment_uri:`goodbrief://article_attachment/${row.attachment_id}`};
}

export async function getAttachmentPreview(user:string,id:string,args:{article?:string;query?:string;offset?:number;revision?:string}={},read:typeof queryOne=queryOne) {
  if(args.query && args.query.length>500) throw new Error("Search must be at most 500 characters");
  if(args.offset!==undefined && (!Number.isSafeInteger(args.offset)||args.offset<0||args.offset>1_000_000)) throw new Error("Invalid text offset");
  const file=await read<AttachmentDocument>(`SELECT x.id,x.article_id,x.file_name,x.mime_type,x.extracted_text,x.indexing_status,x.text_layout_version,x.ocr_status
    FROM article_attachments x JOIN articles a ON a.id=x.article_id AND a.user_id=$1
    JOIN feeds f ON f.id=a.feed_id AND f.user_id=$1
    WHERE x.user_id=$1 AND x.id=$2 AND ($3::uuid IS NULL OR x.article_id=$3)`,[user,id,args.article||null]);
  if(!file) throw new Error("File not found");
  const revision=textRevision(file),text=file.extracted_text||"",q=args.query?.trim()||"";
  let headline="";
  if(q && text) {
    const result=await read<{headline:string}>(`SELECT ts_headline('english',$1,websearch_to_tsquery('english',$2),
      'StartSel=<mark>,StopSel=</mark>,MaxFragments=2,MaxWords=30,MinWords=12') AS headline`,[text,q]);
    headline=result?.headline||"";
  }
  const match=locateAttachmentMatch(file,headline);
  const stale=!!args.revision && args.revision!==revision;
  const focus=Math.min(text.length,(!stale && args.offset!==undefined)?args.offset:match?.offset||0);
  // Bounded, contiguous windows. Form feeds prevent a PDF passage crossing pages.
  let start=Math.max(0,focus-600),end=Math.min(text.length,start+6000);
  const pageStart=focus>0?text.lastIndexOf("\f",focus-1)+1:0;
  const pageEnd=text.indexOf("\f",focus);
  start=Math.max(start,pageStart);end=Math.min(start+6000,pageEnd<0?text.length:pageEnd);
  // Never cut a UTF-16 surrogate pair at a window boundary.
  if(start>0 && /[\uDC00-\uDFFF]/.test(text[start]||"")) start--;
  if(/[\uDC00-\uDFFF]/.test(text[end]||"")) end++;
  let parts=[{text:text.slice(start,end),match:false}];
  if(q && end>start) {
    const result=await read<{headline:string}>(`SELECT ts_headline('english',$1,websearch_to_tsquery('english',$2),
      'StartSel=<mark>,StopSel=</mark>,HighlightAll=true') AS headline`,[text.slice(start,end),q]);
    parts=headlineParts(result?.headline||text.slice(start,end));
  }
  const location={offset:focus,revision,page:pageAt(file,focus)};
  return {id:file.id,article_id:file.article_id,file_name:file.file_name,mime_type:file.mime_type,
    indexing_status:file.indexing_status,ocr_status:file.ocr_status||"none",total_characters:text.length,offset:start,end_offset:end,
    previous_offset:start>0?Math.max(0,start-5400):null,
    next_offset:(text[end]==="\f"?end+1:end)<text.length?(text[end]==="\f"?end+1:end):null,
    location,parts,query:q,match_location:match,location_changed:stale,
    pdf_page_links_available:file.mime_type==="application/pdf" && file.text_layout_version===1,
    location_unit:isPresentation(file.mime_type)?"slide":"page",
    preview_url:attachmentUrl(file.article_id,file.id,q,location),
    text_note:"Extracted text and any opt-in OCR; tables and layout may differ. OCR may contain errors: verify against the original. At most 1 million characters are indexed."};
}
