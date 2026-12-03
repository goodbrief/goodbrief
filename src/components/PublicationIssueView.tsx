import { errorMessage } from "@/lib/errorMessage";
import { useEffect, useState } from "react";
import { BarChart3, BookOpen, Building2, Download, Eye, FileText, Loader2, RefreshCw, Table2 } from "lucide-react";
import { http } from "@/lib/http";
import { createSignedUrl } from "@/lib/storage";
import { useToast } from "@/hooks/use-toast";

interface PublicationSummary {
  issue_title: string;
  issue_label: string;
  executive_summary: string;
  key_metrics: Array<{ label: string; value: string; context: string; page: string }>;
  dossier: { title: string; thesis: string; chapters: Array<{ title: string; pages: string; summary: string; key_points: string[] }> };
  sections: Array<{ title: string; section_type: string; pages: string; summary: string; key_points: string[] }>;
  highlighted_companies: Array<{ name: string; ticker: string; context: string; investment_case: string; risks: string; pages: string }>;
  visual_findings: Array<{ title: string; visual_type: string; pages: string; evidence: string; takeaway: string }>;
  bottom_line: string;
}

interface IssueState {
  article_id: string;
  publication_title: string;
  issue_number?: string | null;
  page_count?: number | null;
  size_bytes: number;
  storage_path: string;
  file_name: string;
  status: "pending" | "extracting" | "summarizing" | "complete" | "failed";
  error?: string | null;
  summary_json?: PublicationSummary | null;
  ai_summary?: string | null;
}

function KeyPoints({ items }: { items: string[] }) {
  if (!items?.length) return null;
  return <ul className="mt-3 space-y-1.5 text-sm text-article-excerpt">{items.map((item, i) => <li key={i} className="flex gap-2"><span className="mt-2 h-1 w-1 rounded-full bg-primary flex-shrink-0" /><span>{item}</span></li>)}</ul>;
}

export default function PublicationIssueView({ articleId, onSummaryReady }: { articleId: string; onSummaryReady?: (html?: string) => void }) {
  const [issue, setIssue] = useState<IssueState | null>(null);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [tab, setTab] = useState<"brief" | "pdf">("brief");
  const { toast } = useToast();

  const load = async () => {
    const data = await http.get<IssueState>(`/api/publications/issues/${articleId}`);
    setIssue(data);
    return data;
  };

  useEffect(() => {
    setLoading(true);
    setIssue(null);
    setPdfUrl(null);
    setTab("brief");
    load().catch((error) => toast({ title: "Could not load publication", description: error.message, variant: "destructive" })).finally(() => setLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articleId]);

  useEffect(() => {
    if (!issue || !["extracting", "summarizing"].includes(issue.status)) return;
    const timer = window.setInterval(() => load().catch(() => undefined), 5000);
    return () => window.clearInterval(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issue?.status, articleId]);

  const openPdf = async () => {
    if (!issue) return;
    if (!pdfUrl) {
      const { data, error } = await createSignedUrl("note-attachments", issue.storage_path, 3600);
      if (error || !data) throw new Error(error?.message || "Could not open PDF");
      setPdfUrl(data.signedUrl);
    }
    setTab("pdf");
  };

  const process = async () => {
    setProcessing(true);
    try {
      await http.post(`/api/publications/issues/${articleId}/process`, {});
      const updated = await load();
      onSummaryReady?.(updated.ai_summary);
      toast({ title: "Issue brief ready" });
    } catch (error: unknown) {
      const updated = await load().catch(() => undefined);
      if (updated?.status === "complete") {
        onSummaryReady?.(updated.ai_summary || undefined);
        toast({ title: "Issue brief ready" });
        return;
      }
      if (updated && ["extracting", "summarizing"].includes(updated.status)) {
        toast({ title: "Issue analysis continues", description: "The browser request ended, but the server is still reading the PDF. This page will update automatically." });
        return;
      }
      toast({ title: "Issue processing failed", description: errorMessage(error), variant: "destructive" });
    } finally {
      setProcessing(false);
    }
  };

  if (loading) return <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading issue…</div>;
  if (!issue) return null;
  const summary = issue.summary_json;
  const busy = processing || ["extracting", "summarizing"].includes(issue.status);

  return (
    <div className="mb-8">
      <div className="mb-5 flex flex-wrap items-center gap-2 border-y border-border py-3">
        <button onClick={() => setTab("brief")} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${tab === "brief" ? "bg-foreground text-background" : "bg-secondary text-muted-foreground hover:text-foreground"}`}><BookOpen className="h-3.5 w-3.5" /> Issue brief</button>
        <button onClick={() => openPdf().catch((error) => toast({ title: "Could not open PDF", description: error.message, variant: "destructive" }))} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${tab === "pdf" ? "bg-foreground text-background" : "bg-secondary text-muted-foreground hover:text-foreground"}`}><Eye className="h-3.5 w-3.5" /> Original PDF</button>
        <span className="ml-auto text-[11px] text-muted-foreground">{issue.page_count ? `${issue.page_count} PDF pages · ` : ""}{(issue.size_bytes / 1024 / 1024).toFixed(1)} MB</span>
        {pdfUrl && <a href={pdfUrl} download={issue.file_name} className="p-1.5 text-muted-foreground hover:text-foreground" title="Download original PDF"><Download className="h-4 w-4" /></a>}
      </div>

      {tab === "pdf" ? (
        pdfUrl ? <iframe src={pdfUrl} title={issue.file_name} className="h-[72vh] min-h-[520px] w-full rounded-xl border border-border bg-secondary" /> : null
      ) : busy ? (
        <div className="rounded-xl border border-border bg-secondary/25 px-5 py-8 text-center">
          <Loader2 className="mx-auto h-6 w-6 animate-spin text-primary" />
          <p className="mt-3 text-sm font-medium">{issue.status === "extracting" ? "Extracting searchable text" : "Reading every page, table and graphic"}</p>
          <p className="mt-1 text-xs text-muted-foreground">Long issues are analyzed in page ranges and then synthesized into one verified structure.</p>
        </div>
      ) : !summary ? (
        <div className="rounded-xl border border-border bg-secondary/20 px-5 py-6">
          <div className="flex items-start gap-3"><FileText className="mt-0.5 h-5 w-5 text-primary" /><div className="flex-1"><p className="text-sm font-medium">No completed issue brief</p><p className="mt-1 text-xs text-muted-foreground">The original PDF is stored. Processing uses your selected PDF Publication Brief model and your own provider key.</p>{issue.error && <p className="mt-2 text-xs text-destructive">{issue.error}</p>}</div></div>
          <button onClick={process} className="mt-4 inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"><RefreshCw className="h-4 w-4" /> {issue.status === "failed" ? "Retry issue analysis" : "Analyze issue"}</button>
        </div>
      ) : (
        <div className="space-y-10">
          <section><p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-primary">Issue map</p><p className="font-serif text-lg leading-relaxed text-article-excerpt">{summary.executive_summary}</p></section>

          {summary.key_metrics?.length > 0 && <section><div className="mb-4 flex items-center gap-2"><BarChart3 className="h-4 w-4 text-primary" /><h2 className="font-serif text-xl font-semibold">At a glance</h2></div><div className="grid gap-px overflow-hidden rounded-xl border border-border bg-border sm:grid-cols-2">{summary.key_metrics.map((metric, i) => <div key={i} className="bg-background p-4"><p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{metric.label}</p><p className="mt-1 font-serif text-2xl font-semibold text-foreground">{metric.value}</p><p className="mt-2 text-xs leading-relaxed text-article-excerpt">{metric.context}</p><p className="mt-2 text-[10px] text-muted-foreground">p. {metric.page}</p></div>)}</div></section>}

          {summary.dossier?.title && <section><div className="mb-4 border-l-4 border-primary pl-4"><p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-primary">Cover dossier</p><h2 className="mt-1 font-serif text-2xl font-semibold">{summary.dossier.title}</h2><p className="mt-2 text-sm leading-relaxed text-article-excerpt">{summary.dossier.thesis}</p></div><div className="divide-y divide-border border-y border-border">{summary.dossier.chapters.map((chapter, i) => <article key={i} className="grid gap-3 py-5 sm:grid-cols-[72px_1fr]"><div className="text-xs font-medium text-muted-foreground">pp. {chapter.pages}</div><div><h3 className="font-serif text-lg font-semibold">{chapter.title}</h3><p className="mt-2 text-sm leading-relaxed text-article-excerpt">{chapter.summary}</p><KeyPoints items={chapter.key_points} /></div></article>)}</div></section>}

          {summary.highlighted_companies?.length > 0 && <section><div className="mb-4 flex items-center gap-2"><Building2 className="h-4 w-4 text-primary" /><h2 className="font-serif text-xl font-semibold">Companies in focus</h2></div><div className="grid gap-3 md:grid-cols-2">{summary.highlighted_companies.map((company, i) => <article key={i} className="rounded-xl border border-border p-4"><div className="flex items-baseline justify-between gap-3"><h3 className="font-serif text-lg font-semibold">{company.name}</h3><span className="font-mono text-[10px] text-muted-foreground">{company.ticker || `p. ${company.pages}`}</span></div><p className="mt-2 text-sm text-article-excerpt">{company.context}</p><p className="mt-3 text-xs leading-relaxed"><strong>Investment case:</strong> {company.investment_case}</p><p className="mt-2 text-xs leading-relaxed text-muted-foreground"><strong>Risks:</strong> {company.risks}</p><p className="mt-3 text-[10px] text-muted-foreground">pp. {company.pages}</p></article>)}</div></section>}

          {summary.sections?.length > 0 && <section><div className="mb-4 flex items-center gap-2"><BookOpen className="h-4 w-4 text-primary" /><h2 className="font-serif text-xl font-semibold">Across the issue</h2></div><div className="space-y-3">{summary.sections.map((section, i) => <details key={i} className="group rounded-xl border border-border bg-background open:bg-secondary/15"><summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3"><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{section.title}</span><span className="mt-0.5 block text-[10px] uppercase tracking-wider text-muted-foreground">{section.section_type}</span></span><span className="text-[10px] text-muted-foreground">pp. {section.pages}</span></summary><div className="border-t border-border px-4 py-4"><p className="text-sm leading-relaxed text-article-excerpt">{section.summary}</p><KeyPoints items={section.key_points} /></div></details>)}</div></section>}

          {summary.visual_findings?.length > 0 && <section><div className="mb-4 flex items-center gap-2"><Table2 className="h-4 w-4 text-primary" /><h2 className="font-serif text-xl font-semibold">Visual evidence</h2></div><div className="overflow-hidden rounded-xl border border-border"><table className="w-full text-left text-xs"><thead className="bg-secondary/60 text-muted-foreground"><tr><th className="px-3 py-2 font-medium">Graphic</th><th className="hidden px-3 py-2 font-medium sm:table-cell">Evidence read from page</th><th className="px-3 py-2 font-medium">Takeaway</th></tr></thead><tbody className="divide-y divide-border">{summary.visual_findings.map((visual, i) => <tr key={i} className="align-top"><td className="px-3 py-3"><p className="font-medium text-foreground">{visual.title}</p><p className="mt-1 text-[10px] text-muted-foreground">{visual.visual_type} · pp. {visual.pages}</p></td><td className="hidden px-3 py-3 leading-relaxed text-article-excerpt sm:table-cell">{visual.evidence}</td><td className="px-3 py-3 leading-relaxed text-article-excerpt">{visual.takeaway}</td></tr>)}</tbody></table></div></section>}

          <section className="rounded-xl bg-foreground px-5 py-5 text-background"><div className="mb-2 flex items-center gap-2 text-background/70"><BarChart3 className="h-4 w-4" /><span className="text-[10px] font-semibold uppercase tracking-[0.2em]">Bottom line</span></div><p className="font-serif text-lg leading-relaxed">{summary.bottom_line}</p></section>
        </div>
      )}
    </div>
  );
}
