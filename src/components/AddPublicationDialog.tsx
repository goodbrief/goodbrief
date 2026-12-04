import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import { useEffect, useRef, useState } from "react";
import { BookOpen, FileUp, Globe, Loader2, Search, Sparkles, X } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { http } from "@/lib/http";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { fetchPublicationAdapters, publicationAdapterById, type PublicationAdapterDescriptor, type PublicationAdapterId } from "@/lib/publicationAdapters";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  feeds: Array<{ id: string; title: string; feedType?: string }>;
  onAdded: () => void;
}
interface PreviewIssue { title: string; pdfUrl: string; publishedAt: string; issueNumber?: string | null; coverImageUrl?: string | null; }

export default function AddPublicationDialog({ open, onOpenChange, feeds, onAdded }: Props) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const [tab, setTab] = useState<"subscribe" | "upload">("subscribe");
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("Publications");
  const [prompt, setPrompt] = useState("");
  const [autoProcess, setAutoProcess] = useState(true);
  const [initialLimit, setInitialLimit] = useState(1);
  const [preview, setPreview] = useState<PreviewIssue[]>([]);
  const [adapters, setAdapters] = useState<PublicationAdapterDescriptor[]>([]);
  const [adapterId, setAdapterId] = useState<PublicationAdapterId | "">("");
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [manualTitle, setManualTitle] = useState("");
  const [manualDate, setManualDate] = useState("");
  const [manualIssue, setManualIssue] = useState("");
  const [manualFeedId, setManualFeedId] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  useEffect(() => {
    if (open) void fetchPublicationAdapters().then(setAdapters).catch(() => setAdapters([]));
  }, [open]);
  useEffect(() => {
    if (open) return;
    setTab("subscribe"); setUrl(""); setTitle(""); setCategory("Publications"); setPrompt(""); setPreview([]); setAdapterId("");
    setFile(null); setManualTitle(""); setManualDate(""); setManualIssue(""); setManualFeedId("");
  }, [open]);
  if (!open) return null;

  const choosePreset = (adapter: PublicationAdapterDescriptor) => {
    setAdapterId(adapter.id); setUrl(adapter.presetUrl || ""); setTitle(adapter.defaultTitle || "");
    setCategory(adapter.defaultCategory || "Publications"); setPrompt("");
    setInitialLimit(adapter.recommendedInitialIssueLimit || 1); setPreview([]);
  };
  const checkSource = async () => {
    setChecking(true);
    try {
      const data = await http.post<{ adapter: PublicationAdapterDescriptor; issues: PreviewIssue[] }>("/api/publications/preview", { url, adapter_id: adapterId || undefined });
      setPreview(data.issues || []);
      setAdapterId(data.adapter.id);
      if (!category.trim() && data.adapter.defaultCategory) setCategory(data.adapter.defaultCategory);
      if (!title.trim()) setTitle(new URL(url).hostname.replace(/^www\./, ""));
    } catch (error: unknown) {
      setPreview([]); toast({ title: "No PDF issues found", description: errorMessage(error), variant: "destructive" });
    } finally { setChecking(false); }
  };
  const subscribe = async () => {
    setSaving(true);
    try {
      const feed = await http.post<{ id: string }>("/api/publications/sources", {
        url, title, category, adapter_id: adapterId || undefined, publication_prompt: prompt, auto_process: autoProcess,
        initial_issue_limit: initialLimit, include_in_recaps: true,
      });
      void http.post(`/api/publications/sources/${feed.id}/sync`, {}).catch(console.error);
      toast({ title: "Publication followed", description: `${initialLimit === 1 ? "The latest issue is" : `The latest ${initialLimit} issues are`} being imported. Later checks add only genuinely new releases.` });
      onAdded(); onOpenChange(false);
    } catch (error: unknown) {
      toast({ title: "Could not follow publication", description: errorMessage(error), variant: "destructive" });
    } finally { setSaving(false); }
  };
  const upload = async () => {
    if (!file) return;
    setSaving(true);
    try {
      const signed = await http.post<{ url: string; path: string; headers:Record<string,string> }>("/api/publications/upload-url", { file_name: file.name, size_bytes: file.size });
      const put = await fetch(signed.url, { method: "PUT", headers: signed.headers, body: file });
      if (!put.ok) throw new Error(`PDF upload failed (${put.status})`);
      await http.post("/api/publications/import", {
        storage_path: signed.path, title: manualTitle, published_at: manualDate || undefined,
        issue_number: manualIssue, feed_id: manualFeedId || undefined,
      });
      toast({ title: "Issue added", description: "The searchable PDF and visual issue brief are ready." });
      onAdded(); onOpenChange(false);
    } catch (error: unknown) {
      toast({ title: "Publication import failed", description: errorMessage(error), variant: "destructive" });
    } finally { setSaving(false); }
  };
  const publicationFeeds = feeds.filter((feed) => feed.feedType === "publication");
  const selectedAdapter = publicationAdapterById(adapters, adapterId);
  const presets = adapters.filter((adapter) => adapter.discoverable && adapter.presetUrl);

  return <Modal label="Add Publication Dialog" onClose={() => onOpenChange(false)} closeDisabled={saving}><div className="fixed inset-0 z-50 flex items-end justify-center bg-foreground/40 backdrop-blur-sm sm:items-center sm:p-4">
    <div className="flex max-h-[92vh] min-h-[560px] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-background shadow-xl sm:rounded-2xl">
      <div className="flex items-center justify-between border-b border-border px-5 py-4">
        <div><h2 className="flex items-center gap-2 font-serif text-lg font-semibold"><BookOpen className="h-4 w-4 text-primary" /> Add publication</h2><p className="mt-0.5 text-xs text-muted-foreground">Follow recurring PDF issues or add one manually.</p></div>
        <button onClick={() => !saving && onOpenChange(false)} className="rounded-lg p-1 hover:bg-secondary"><X className="h-5 w-5 text-muted-foreground" /></button>
      </div>
      <div className="grid grid-cols-2 border-b border-border">
        <button onClick={() => setTab("subscribe")} className={`px-4 py-3 text-sm font-medium ${tab === "subscribe" ? "border-b-2 border-primary" : "text-muted-foreground"}`}>Follow a publication</button>
        <button onClick={() => setTab("upload")} className={`px-4 py-3 text-sm font-medium ${tab === "upload" ? "border-b-2 border-primary" : "text-muted-foreground"}`}>Upload an issue</button>
      </div>
      <div className="flex-1 overflow-y-auto p-5">
        {tab === "subscribe" ? <div className="space-y-5">
          {presets.map((adapter) => <button key={adapter.id} onClick={() => choosePreset(adapter)} className="w-full overflow-hidden rounded-xl border border-border text-left hover:border-primary/50">
            <div className="flex items-center gap-4 p-4"><div className="flex h-14 w-11 items-center justify-center bg-[#00755D] text-lg font-black text-white">{adapter.id === "swissquote" ? "SQ" : "PDF"}</div><div className="flex-1"><p className="text-sm font-semibold">{adapter.defaultTitle || adapter.label}</p><p className="mt-1 text-xs text-muted-foreground">{adapter.label} · {adapter.defaultPrompt ? "structure default included" : "generic issue structure"}</p></div><Sparkles className="h-4 w-4 text-primary" /></div>
            <div className="border-t border-border bg-secondary/25 px-4 py-2 text-[10px] text-muted-foreground">{adapter.description}</div>
          </button>)}
          <div><label className="mb-1.5 block text-xs font-medium">Archive or PDF-feed URL</label><div className="flex gap-2"><Input value={url} onChange={(e) => { setUrl(e.target.value); setPreview([]); setAdapterId(""); }} placeholder="https://publisher.example/issues or feed.xml" /><button onClick={checkSource} disabled={checking || !url.trim()} className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-medium disabled:opacity-40">{checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />} Check</button></div><p className="mt-1 text-[10px] text-muted-foreground">RSS/Atom works when each item links or encloses a PDF. Other archive websites need a registered source adapter.</p></div>
          {preview.length > 0 && <div className="rounded-xl border border-border"><div className="border-b border-border px-3 py-2"><p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Detected by {selectedAdapter?.label || "publication adapter"}</p><p className="mt-0.5 text-[10px] text-muted-foreground">{selectedAdapter?.description}</p></div>{preview.slice(0, 3).map((issue) => <div key={issue.pdfUrl} className="flex items-center gap-3 border-b border-border/70 px-3 py-2.5 last:border-0">{issue.coverImageUrl ? <img src={issue.coverImageUrl} alt="" className="h-12 w-9 rounded-sm object-cover" /> : <FileUp className="h-4 w-4 text-muted-foreground" />}<div className="min-w-0"><p className="truncate text-xs font-medium">{issue.title}</p><p className="mt-0.5 text-[10px] text-muted-foreground">{issue.issueNumber ? `Issue ${issue.issueNumber} · ` : ""}{new Date(issue.publishedAt).toLocaleDateString(undefined, { timeZone })}</p></div></div>)}</div>}
          <div className="grid gap-3 sm:grid-cols-2"><div><label className="mb-1.5 block text-xs font-medium">Publication name</label><Input value={title} onChange={(e) => setTitle(e.target.value)} /></div><div><label className="mb-1.5 block text-xs font-medium">Category</label><Input value={category} onChange={(e) => setCategory(e.target.value)} /></div></div>
          <div className="rounded-xl border border-border p-4"><div className="flex items-start gap-3"><Sparkles className="mt-0.5 h-4 w-4 text-primary" /><div className="flex-1"><p className="text-sm font-medium">Analyze new issues automatically</p><p className="mt-0.5 text-xs text-muted-foreground">Uses your selected model and provider key for the initial selection below and future releases. Older archive issues are never added automatically later.</p></div><Switch checked={autoProcess} onCheckedChange={setAutoProcess} /></div></div>
          <div><label className="mb-1.5 block text-xs font-medium">Initial historical import (one time)</label><select value={initialLimit} onChange={(e) => setInitialLimit(Number(e.target.value))} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"><option value={1}>Latest issue only</option><option value={3}>Latest 3 issues</option><option value={6}>Latest 6 issues</option></select><p className="mt-1 text-[10px] text-muted-foreground">Only this explicitly selected newest set is imported from the existing archive. Scheduled checks then move forward from the latest known issue.</p></div>
          <div><label className="mb-1.5 block text-xs font-medium">Publication-specific structure override (optional)</label><textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={8} className="w-full resize-y rounded-lg bg-secondary px-3 py-2.5 font-mono text-xs outline-none focus:ring-1 focus:ring-primary" placeholder={selectedAdapter?.defaultPrompt || "Recurring sections, figures, and issue structure…"} /><p className="mt-1 text-[10px] text-muted-foreground">{selectedAdapter?.defaultPrompt && !prompt.trim() ? `Inheriting the ${selectedAdapter.label} default shown above. ` : ""}An override replaces the adapter default and is appended to the global PDF Publication Brief prompt.</p></div>
          <button onClick={subscribe} disabled={saving || !url.trim() || !title.trim()} className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground disabled:opacity-40">{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Globe className="h-4 w-4" />} Follow publication</button>
        </div> : <div className="space-y-5">
          <button onClick={() => fileInput.current?.click()} className="flex min-h-40 w-full flex-col items-center justify-center rounded-xl border border-dashed border-border bg-secondary/15 p-6 text-center hover:border-primary/50"><FileUp className="h-7 w-7 text-primary" /><p className="mt-3 text-sm font-medium">{file ? file.name : "Choose a PDF issue"}</p><p className="mt-1 text-xs text-muted-foreground">Up to 100 MB · private · text and visual pages both processed</p><input ref={fileInput} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => { const next = e.target.files?.[0] || null; setFile(next); if (next && !manualTitle) setManualTitle(next.name.replace(/\.pdf$/i, "")); }} /></button>
          <div><label className="mb-1.5 block text-xs font-medium">Issue title</label><Input value={manualTitle} onChange={(e) => setManualTitle(e.target.value)} /></div>
          <div className="grid gap-3 sm:grid-cols-2"><div><label className="mb-1.5 block text-xs font-medium">Published date</label><Input type="date" value={manualDate} onChange={(e) => setManualDate(e.target.value)} /></div><div><label className="mb-1.5 block text-xs font-medium">Issue number</label><Input value={manualIssue} onChange={(e) => setManualIssue(e.target.value)} /></div></div>
          <div><label className="mb-1.5 block text-xs font-medium">Add to publication</label><select value={manualFeedId} onChange={(e) => setManualFeedId(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"><option value="">Manual publications</option>{publicationFeeds.map((feed) => <option key={feed.id} value={feed.id}>{feed.title}</option>)}</select></div>
          <div className="rounded-xl bg-secondary/30 px-4 py-3 text-xs leading-relaxed text-muted-foreground"><strong className="text-foreground">What happens:</strong> GoodBrief extracts complete searchable text without AI, sends every visual page range to your model, stores the original PDF, and builds the structured issue view.</div>
          <button onClick={upload} disabled={saving || !file || !manualTitle.trim()} className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground disabled:opacity-40">{saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Uploading and reading issue…</> : <><FileUp className="h-4 w-4" /> Add and analyze issue</>}</button>
        </div>}
      </div>
    </div>
  </div></Modal>;
}
