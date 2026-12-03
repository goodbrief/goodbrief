import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Copy, Eye, FileText, Loader2, Search, X } from "lucide-react";
import { http } from "@/lib/http";
import { useRouteField } from "@/hooks/useAppRoute";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

type Preview = {
  file_name:string; mime_type:string; indexing_status:string; total_characters:number;
  offset:number; end_offset:number; next_offset:number|null; previous_offset:number|null;
  parts:{text:string;match:boolean}[]; location:{offset:number;revision:string;page:number|null};
  match_location:{offset:number}|null; location_changed:boolean; preview_url:string;
  pdf_page_links_available:boolean;
};
export default function AttachmentPreview({articleId,file,onClose}:{articleId:string;file:{id:string;file_name:string;mime_type?:string};onClose:()=>void}) {
  const [query,setQuery]=useRouteField("fileQuery");
  const [offset,setOffset]=useRouteField("fileOffset");
  const [revision,setRevision]=useRouteField("fileRevision");
  const [draft,setDraft]=useState(query);
  const [data,setData]=useState<Preview|null>(null);
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(true);
  const [retry,setRetry]=useState(0);
  const [mode,setMode]=useState<"text"|"original">(query?"text":file.mime_type==="application/pdf"||["image/png","image/jpeg","image/webp"].includes(file.mime_type||"")?"original":"text");
  const [blobUrl,setBlobUrl]=useState<string|null>(null);
  const [binaryError,setBinaryError]=useState("");
  const textPane=useRef<HTMLDivElement>(null);
  const base=`/api/articles/${articleId}/attachments/${file.id}`;
  useEffect(()=>{setDraft(query);if(query)setMode("text");},[query]);
  useEffect(()=>{
    let active=true;setLoading(true);setError("");setData(null);
    http.get<Preview>(`${base}/preview`,{query:{query:query||undefined,offset:offset||undefined,revision:revision||undefined},timeoutMs:30000})
      .then(value=>{if(active)setData(value);}).catch(e=>{if(active)setError(e instanceof Error?e.message:"Could not load preview.");})
      .finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[base,query,offset,revision,retry]);
  useEffect(()=>{
    if(mode!=="text"||!data) return;
    const mark=textPane.current?.querySelector("mark");
    if(mark) mark.scrollIntoView?.({block:"center"});
    else if(textPane.current) textPane.current.scrollTop=0;
  },[data,mode]);
  const mime=data?.mime_type||file.mime_type||"";
  const isPdf=mime==="application/pdf",isImage=["image/png","image/jpeg","image/webp"].includes(mime);
  const isPresentation=mime==="application/vnd.openxmlformats-officedocument.presentationml.presentation";
  useEffect(()=>{
    if(mode!=="original"||(!isPdf&&!isImage)) return;
    let active=true,url:string|undefined;setBlobUrl(null);setBinaryError("");
    http.getBlob(`${base}/download`,{timeoutMs:120000}).then(blob=>{
      // Only validated PDF/raster MIME types ever enter a visual element. DOCX,
      // Markdown and text are React-escaped text, never HTML or external viewers.
      url=URL.createObjectURL(new Blob([blob],{type:mime}));
      if(active)setBlobUrl(url);else URL.revokeObjectURL(url);
    }).catch(e=>{if(active)setBinaryError(e instanceof Error?e.message:"Could not load original file.");});
    return ()=>{active=false;if(url)URL.revokeObjectURL(url);};
  },[base,mode,mime,isPdf,isImage,retry]);
  function go(position:number) {setOffset(String(position));setRevision(data?.location.revision||"");}
  const pdfUrl=blobUrl?`${blobUrl}#page=${data?.location.page||1}&view=FitH`:null;
  return <section aria-label={`Preview of ${file.file_name}`} className="border-t border-border bg-background">
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
      <Button size="sm" variant={mode==="text"?"secondary":"ghost"} onClick={()=>setMode("text")}><FileText className="mr-1.5 h-4 w-4" />Text preview</Button>
      {(isPdf||isImage)&&<Button size="sm" variant={mode==="original"?"secondary":"ghost"} onClick={()=>setMode("original")}><Eye className="mr-1.5 h-4 w-4" />{isPdf?"Original PDF":"Image"}</Button>}
      {data?.location.page&&<span className="text-xs text-muted-foreground">{isPresentation?"Slide":"PDF page"} {data.location.page}</span>}
      <div className="ml-auto flex items-center gap-1">
        <Button size="icon" variant="ghost" disabled={!data} aria-label="Copy passage link" title="Copy passage link" onClick={()=>navigator.clipboard.writeText(data!.preview_url).then(()=>toast.success("Passage link copied")).catch(()=>toast.error("Could not copy link"))}><Copy className="h-4 w-4" /></Button>
        <Button size="icon" variant="ghost" aria-label="Close file preview" onClick={onClose}><X className="h-4 w-4" /></Button>
      </div>
    </div>
    <form className="flex gap-2 px-3 py-2" onSubmit={e=>{e.preventDefault();setQuery(draft.trim());setOffset("");setRevision("");setMode("text");}}>
      <input aria-label="Find in attached file" className="min-w-0 flex-1 rounded-md border border-input bg-background px-3 py-1.5 text-sm" value={draft} maxLength={500} onChange={e=>setDraft(e.target.value)} placeholder="Find in this file…" />
      <Button variant="outline" size="sm" type="submit"><Search className="mr-1 h-4 w-4" />Find</Button>
    </form>
    {data?.location_changed&&<p role="status" className="px-4 py-2 text-sm text-muted-foreground">The text index changed. {query?"We found the passage again using your search.":"Showing the beginning instead of an outdated location."}</p>}
    {loading?<p role="status" className="p-5 text-sm text-muted-foreground">Loading preview…</p>:error?<p role="alert" className="p-5 text-sm text-destructive">{error} <button className="underline" onClick={()=>setRetry(n=>n+1)}>Retry</button></p>:mode==="text"?<>
      <div ref={textPane} tabIndex={0} aria-label="Attachment text" className="max-h-[65vh] overflow-auto px-4 py-6 sm:px-8">
        {query&&!data?.match_location&&<p className="mb-3 text-sm text-muted-foreground">No highlighted text match. The filename may have matched, or the query may contain only exclusions.</p>}
        {data?.total_characters&&data.indexing_status!=="no_text"?<div className="mx-auto max-w-[76ch] whitespace-pre-wrap break-words font-serif text-[15px] leading-relaxed">
          {data.parts.map((p,i)=>p.match?<mark key={i} className="rounded-sm bg-yellow-200/70 text-foreground dark:bg-yellow-700/50">{p.text}</mark>:<span key={i}>{p.text}</span>)}
        </div>:<p className="text-sm text-muted-foreground">{data?.indexing_status==="failed"?"Text extraction failed. You can retry it from the file controls.":"No searchable text is available yet. For images or scanned PDFs, use Run OCR in the file controls."} {(isPdf||isImage)&&"Use the original preview above."}</p>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground">
        <Button variant="ghost" size="sm" disabled={data?.previous_offset==null} onClick={()=>go(data!.previous_offset!)}><ChevronLeft className="mr-1 h-4 w-4" />Previous passage</Button>
        <span>{data?.total_characters?`Text ${data.offset+1}–${data.end_offset} of ${data.total_characters}`:"Filename-only search"}</span>
        <Button variant="ghost" size="sm" disabled={data?.next_offset==null} onClick={()=>go(data!.next_offset!)}>Next passage<ChevronRight className="ml-1 h-4 w-4" /></Button>
      </div>
      <p className="px-4 pb-3 text-xs text-muted-foreground">{isPresentation?"Slide text, tables and speaker notes. Visual layouts, charts and image text are not rendered; download the original deck or attach a PDF for a visual preview. ":"Extracted text; tables and layout may differ from the original. "}{data?.indexing_status==="partial"&&"Only the first 1 million characters are indexed. "}{isPdf&&!data?.pdf_page_links_available&&"Reindex this file to enable precise PDF page links."}</p>
    </>:binaryError?<p role="alert" className="p-5 text-sm text-destructive">{binaryError} <button className="underline" onClick={()=>setRetry(n=>n+1)}>Retry</button></p>:!blobUrl?<p role="status" className="flex items-center gap-2 p-5 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading original file…</p>:<>
      {isPdf?
        // Browser-native PDF viewers provide their own isolation. An iframe
        // sandbox blocks them in several browsers (MDN iframe/PDF guidance).
        <iframe src={pdfUrl!} title={`PDF preview: ${file.file_name}`} referrerPolicy="no-referrer" className="h-[72vh] min-h-[400px] w-full border-0" />:
        <img src={blobUrl} alt={file.file_name} className="mx-auto max-h-[75vh] max-w-full object-contain p-3" />}
      <p className="px-4 py-2 text-xs text-muted-foreground">{isPdf?"Page jumps depend on your browser’s PDF viewer; highlighted matches are in Text preview. ":""}<a href={isPdf?pdfUrl!:blobUrl} target="_blank" rel="noopener noreferrer" className="underline">Open original in a new tab</a></p>
    </>}
  </section>;
}
