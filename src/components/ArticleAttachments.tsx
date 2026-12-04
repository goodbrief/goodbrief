import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { useEffect, useRef, useState } from "react";
import { Download, Eye, FileText, Loader2, Paperclip, RefreshCw, Trash2, ScanText } from "lucide-react";
import { http } from "@/lib/http";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { useRouteField } from "@/hooks/useAppRoute";
import AttachmentPreview from "./AttachmentPreview";

interface ArticleFile {
  id: string; file_name: string; size_bytes: number;
  mime_type?:string; text_layout_version?:number;
  indexing_status: "indexed" | "partial" | "no_text" | "failed";
  ocr_status?: "none"|"queued"|"running"|"retrying"|"failed"|"completed"|"cancelled";
  ocr_error?:string;ocr_model?:string;ocr_pages_total?:number;ocr_pages_done?:number;
  ocr_updated_at?:string;ocr_next_attempt_at?:string;
}
const ocrEligible=(file:ArticleFile)=>["application/pdf","image/png","image/jpeg","image/webp"].includes(file.mime_type||"");
const ocrActive=(file:ArticleFile)=>["queued","running","retrying"].includes(file.ocr_status||"");
const statusText = {
  indexed: "Text searchable",
  partial: "First 1 million characters searchable",
  no_text: "Filename searchable · no extractable text",
  failed: "Filename searchable · text extraction failed",
};

export default function ArticleAttachments({ articleId, targetId }: { articleId: string; targetId?: string }) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const [openFile,setOpenFile]=useRouteField("file");
  const [panel,setPanel]=useRouteField("panel");
  const [,setAiTab]=useRouteField("aiTab");
  const [files, setFiles] = useState<ArticleFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [runOcr,setRunOcr]=useState(false);
  const [ocrConfig,setOcrConfig]=useState<{model:string;ready:boolean;reason:string}|null>(null);
  const [ocrConnection,setOcrConnection]=useState("");
  const input = useRef<HTMLInputElement>(null);
  const target = useRef<HTMLLIElement>(null);
  const base = `/api/articles/${articleId}/attachments`;

  async function reload() {
    setLoading(true); setError("");
    try { setFiles(await http.get<ArticleFile[]>(base)); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not load files."); }
    finally { setLoading(false); }
  }
  useEffect(() => { void reload(); }, [articleId]);
  useEffect(()=>{
    let active=true;
    http.get<{model:string;ready:boolean;reason:string}>("/api/articles/attachment-ocr-settings")
      .then(config=>{if(active)setOcrConfig(config);}).catch(()=>{if(active)setOcrConfig(null);});
    return()=>{active=false;};
  },[articleId,panel]);
  const activeOcrIds=files.filter(ocrActive).map(f=>f.id).join(",");
  useEffect(()=>{
    if(!activeOcrIds)return;
    let active=true;let timer:ReturnType<typeof setTimeout>;
    async function advance() {
      try {
        // A response timeout is NOT a processing failure: the durable server job
        // may still be running. Always reconcile saved status before another step.
        const latest=await http.get<ArticleFile[]>(base);
        if(!active)return;
        setFiles(latest);setOcrConnection("");
        const next=latest.find(f=>ocrActive(f)&&new Date(f.ocr_next_attempt_at||0).getTime()<=Date.now());
        if(next) {
          await http.post(`${base}/${next.id}/ocr/process`,undefined,{timeoutMs:120000});
          if(active){const refreshed=await http.get<ArticleFile[]>(base);if(active)setFiles(refreshed);}
        }
      }catch {if(active)setOcrConnection("Could not refresh OCR progress. The saved job is retained and will also resume through the hourly background worker.");}
      finally {if(active)timer=setTimeout(()=>void advance(),10000);}
    }
    timer=setTimeout(()=>void advance(),1000);
    return()=>{active=false;clearTimeout(timer);};
  },[base,activeOcrIds]);
  function openOcrSettings(){setPanel("ai");setAiTab("prompts");}
  useEffect(() => { if (!loading && targetId) target.current?.scrollIntoView({block:"center"}); }, [loading, targetId]);

  async function upload(file?: File) {
    if (!file || busy) return;
    if (file.size > 100 * 1024 * 1024) { toast.error("Files must be at most 100 MB."); return; }
    setBusy("upload");
    try {
      // Bytes go directly to a private, size-bound storage capability. Never send
      // our Firebase bearer token to storage or proxy large bodies through the API.
      const upload = await http.post<{id:string; url:string; headers:Record<string,string>}>(`${base}/upload-url`, {
        file_name: file.name, size_bytes: file.size,
      });
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 10 * 60 * 1000);
      try {
        const response = await fetch(upload.url, {method:"PUT", headers:upload.headers, body:file, signal:controller.signal, credentials:"omit"});
        if (!response.ok) throw new Error("File upload failed. Please try again.");
      } finally { window.clearTimeout(timer); }
      const wantsOcr=runOcr&&/\.(pdf|png|jpe?g|webp)$/i.test(file.name);
      const saved = await http.post<ArticleFile>(`${base}/${upload.id}/complete`, {file_name:file.name,...(wantsOcr?{run_ocr:true}:{})}, {timeoutMs:120000});
      setFiles(current => [...current, saved]);
      toast.success(saved.indexing_status === "indexed" ? "File attached and searchable" : "File attached", {
        description: saved.indexing_status !== "indexed" ? statusText[saved.indexing_status] : undefined,
      });
    } catch (e) { toast.error(e instanceof Error ? e.message : "Upload failed"); await reload(); }
    finally { setBusy(null); if (input.current) input.current.value = ""; }
  }

  async function action(file: ArticleFile, kind: "download" | "delete" | "reindex" | "ocr" | "cancel") {
    if (busy || (kind === "delete" && !window.confirm(`Remove “${file.file_name}” from this article? This also removes its search text.`))) return;
    setBusy(file.id);
    try {
      if (kind === "download") {
        const blob = await http.getBlob(`${base}/${file.id}/download`, { timeoutMs: 60000 });
        const url = URL.createObjectURL(blob), link = document.createElement("a");
        link.href = url; link.download = file.file_name; document.body.append(link); link.click(); link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      } else if (kind === "delete") {
        await http.del(`${base}/${file.id}`); setFiles(current => current.filter(f => f.id !== file.id));
        if(openFile===file.id)setOpenFile(null);
      } else if(kind==="ocr"||kind==="cancel") {
        if(kind==="ocr"&&!window.confirm(`${file.ocr_status==="none"||!file.ocr_status?"Run":"Resume"} OCR for “${file.file_name}” using ${ocrConfig?.model||"your saved OCR model"}? Uses your own API key and may incur costs. Saved pages will not run again.`))return;
        const updated=await http.post<Partial<ArticleFile>>(`${base}/${file.id}/ocr/${kind==="ocr"?"start":"cancel"}`);
        setFiles(current=>current.map(f=>f.id===file.id?{...f,...updated}:f));
      } else {
        const updated = await http.post<ArticleFile>(`${base}/${file.id}/reindex`, undefined, { timeoutMs: 60000 });
        setFiles(current => current.map(f => f.id === file.id ? updated : f));
        toast.info(statusText[updated.indexing_status]);
      }
    } catch (e) { toast.error(e instanceof Error ? e.message : "File action failed"); }
    finally { setBusy(null); }
  }

  return <section aria-label="Article files" className="space-y-3">
    <div className="flex items-center justify-between gap-3">
      <p className="text-sm text-muted-foreground">Private files for this article{files.length > 0 ? ` · ${files.length}/20` : ""}</p>
      <Button variant="outline" size="sm" disabled={!!busy || loading || !!error || files.length >= 20 || (runOcr&&!ocrConfig?.ready)} onClick={() => input.current?.click()}>
        {busy === "upload" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Paperclip className="mr-1.5 h-4 w-4" />}
        {busy === "upload" ? "Uploading & indexing…" : "Attach file"}
      </Button>
      <input ref={input} type="file" className="hidden" aria-label="Choose a file to attach" accept=".pdf,.docx,.pptx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp" onChange={e => void upload(e.target.files?.[0])} />
    </div>
    <div className="rounded-lg bg-secondary/50 px-3 py-2.5 space-y-1">
      <label className="flex items-center gap-2 text-sm cursor-pointer"><input type="checkbox" checked={runOcr} disabled={!!busy} onChange={e=>setRunOcr(e.target.checked)} className="accent-primary" />Run OCR after upload <span className="text-xs text-muted-foreground">optional</span></label>
      <p className="text-xs text-muted-foreground">{runOcr?`PDFs and images only · ${ocrConfig?.model||"Loading OCR configuration…"} · your own key · may incur costs. `:"Off by default. Regular document-text extraction is free. "}<button onClick={openOcrSettings} className="text-primary underline">OCR model & prompt settings</button></p>
      {runOcr&&<p className="text-xs text-muted-foreground">Skips PDF pages with usable text. OCR: up to 200 pages / 12 MB per image. Other file types use normal text extraction.</p>}
      {runOcr&&!ocrConfig?.ready&&<p role="alert" className="text-xs text-destructive">{ocrConfig?.reason||"OCR configuration could not be loaded. Open settings or reload before enabling OCR."}</p>}
    </div>
    {ocrConnection&&<p role="status" className="text-xs text-muted-foreground">{ocrConnection}</p>}
    {loading ? <p role="status" className="text-sm text-muted-foreground">Loading files…</p> : error ?
      <p role="alert" className="text-sm text-destructive">{error} <button className="underline" onClick={() => void reload()}>Retry</button></p> :
      <ul className="divide-y divide-border rounded-lg border border-border">
        {!files.length && <li className="px-3 py-5 text-sm text-muted-foreground">Attach a presentation PDF, research document or other supporting file.</li>}
        {files.map(file => <li key={file.id} ref={file.id === targetId ? target : undefined} className={file.id === targetId ? "bg-primary/5 ring-1 ring-inset ring-primary/30" : ""}>
          <div className="flex items-center gap-2 px-3 py-3">
          <FileText className="h-5 w-5 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <button className="block max-w-full truncate text-left text-sm font-medium hover:underline focus-visible:outline-primary" title={file.file_name} onClick={()=>setOpenFile(openFile===file.id?null:file.id)}>{file.file_name}</button>
            <p className="text-xs text-muted-foreground">{(file.size_bytes / 1024).toFixed(0)} KB · {file.indexing_status==="partial"&&file.ocr_status&&file.ocr_status!=="none"?"Saved text searchable · OCR incomplete":statusText[file.indexing_status]}</p>
          </div>
          {busy === file.id && <Loader2 className="h-4 w-4 shrink-0 animate-spin" />}
          {(!file.ocr_status||file.ocr_status==="none")&&(file.indexing_status === "failed" || (file.mime_type==="application/pdf"&&!file.text_layout_version)) && <Button variant="ghost" size="icon" disabled={!!busy} aria-label={`Retry text extraction for ${file.file_name}`} title="Reindex text and PDF page locations" onClick={() => void action(file, "reindex")}><RefreshCw className="h-4 w-4" /></Button>}
          <Button variant="ghost" size="icon" aria-label={`Preview ${file.file_name}`} aria-expanded={openFile===file.id} title="Preview file" onClick={()=>setOpenFile(openFile===file.id?null:file.id)}><Eye className="h-4 w-4" /></Button>
          <Button variant="ghost" size="icon" disabled={!!busy} aria-label={`Download ${file.file_name}`} title="Download file" onClick={() => void action(file, "download")}><Download className="h-4 w-4" /></Button>
          <Button variant="ghost" size="icon" disabled={!!busy} aria-label={`Remove ${file.file_name}`} title="Remove file" onClick={() => void action(file, "delete")}><Trash2 className="h-4 w-4 text-muted-foreground" /></Button>
          </div>
          {ocrEligible(file)&&<div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 pb-3 text-xs text-muted-foreground">
            {file.ocr_status&&file.ocr_status!=="none"&&<span role="status">OCR {file.ocr_status} · {file.ocr_pages_done||0}/{file.ocr_pages_total||"?"} pages · {file.ocr_model}{file.ocr_status==="completed"?" · AI text: verify against original":""}{file.ocr_status==="retrying"&&file.ocr_next_attempt_at?` · retry after ${new Date(file.ocr_next_attempt_at).toLocaleString(undefined, { timeZone })}`:""}</span>}
            {file.ocr_error&&<span role="alert" className="basis-full text-destructive">{file.ocr_error}</span>}
            {ocrActive(file)?<button disabled={!!busy} onClick={()=>void action(file,"cancel")} className="underline">Stop OCR (current page may finish)</button>:file.ocr_status!=="completed"&&<button disabled={!!busy} onClick={()=>void action(file,"ocr")} className="inline-flex items-center gap-1 text-primary underline"><ScanText className="h-3.5 w-3.5" />{file.ocr_status==="failed"||file.ocr_status==="cancelled"?"Resume OCR":"Run OCR"}</button>}
          </div>}
          {openFile===file.id&&<AttachmentPreview key={`${file.id}:${file.text_layout_version||0}:${file.indexing_status}:${file.ocr_updated_at||""}`} articleId={articleId} file={file} onClose={()=>setOpenFile(null)} />}
        </li>)}
      </ul>}
    <p className="text-xs leading-relaxed text-muted-foreground">PDF, DOCX, PPTX, TXT, Markdown, CSV and images · up to 100 MB each, 20 files per article. Document text, saved OCR text and filenames appear in Search and MCP; up to 1 million searchable characters per file. PPTX includes slide text, tables and speaker notes; image text and visual charts need a PDF export with OCR. Without opt-in OCR, scans and images are filename-only. Originals are preserved. Files are not automatically added to AI Chat or recaps.</p>
  </section>;
}
