import type { FeedRow } from "@/types/apiRows";
import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import { useEffect, useState } from "react";
import { X, Globe, Loader2, Info, Sparkles, CheckCircle2, AlertCircle, RefreshCw, Pencil } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { http } from "@/lib/http";
import { getCurrentUser } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";
import SchedulePicker, { type ScheduleConfig, DEFAULT_SCHEDULE } from "@/components/SchedulePicker";

interface Props {
  open: boolean;
  onClose: () => void;
  onAdded: () => void;
  editFeed?: {
    id: string;
    title: string;
    url: string;
    category: string;
    extractionConfig?: Record<string, unknown>;
  };
}

type SchemaState = "none" | "detecting" | "preview" | "accepted" | "editing";

function extractionConfigToSchedule(cfg: Record<string, unknown>): ScheduleConfig {
  // If it already has a frequency field it was set via SchedulePicker
  if (cfg.frequency && typeof cfg.frequency === "string") {
    return {
      frequency: cfg.frequency as ScheduleConfig["frequency"],
      hour: typeof cfg.hour === "number" ? cfg.hour : 8,
      day_of_week: typeof cfg.day_of_week === "number" ? cfg.day_of_week : 1,
      every_x_days: typeof cfg.every_x_days === "number" ? cfg.every_x_days : 3,
      reference_date: typeof cfg.reference_date === "string" ? cfg.reference_date : new Date().toISOString().split("T")[0],
      monthly_type: (cfg.monthly_type as ScheduleConfig["monthly_type"]) || "day_of_month",
      day_of_month: typeof cfg.day_of_month === "number" ? cfg.day_of_month : 1,
      week_ordinal: typeof cfg.week_ordinal === "number" ? cfg.week_ordinal : 1,
      monthly_day_of_week: typeof cfg.monthly_day_of_week === "number" ? cfg.monthly_day_of_week : 6,
      month_interval: typeof cfg.month_interval === "number" ? cfg.month_interval : 1,
    };
  }
  // Legacy schedule string
  const s = (cfg.schedule as string) || "daily";
  const hour = typeof cfg.hour === "number" ? cfg.hour : 8;
  if (s === "hourly") return { ...DEFAULT_SCHEDULE, frequency: "hourly", hour };
  if (s === "weekly") return { ...DEFAULT_SCHEDULE, frequency: "weekly", hour, day_of_week: typeof cfg.day_of_week === "number" ? cfg.day_of_week : 1 };
  if (s === "monthly") return { ...DEFAULT_SCHEDULE, frequency: "monthly", hour };
  return { ...DEFAULT_SCHEDULE, frequency: "daily", hour };
}

export default function AddCrawlerDialog({ open, onClose, onAdded, editFeed }: Props) {
  const { toast } = useToast();
  const isEdit = !!editFeed;

  const [url, setUrl] = useState(editFeed?.url || "");
  const [title, setTitle] = useState(editFeed?.title || "");
  const [category, setCategory] = useState(editFeed?.category || "Crawlers");
  const [prompt, setPrompt] = useState((editFeed?.extractionConfig?.extraction_prompt as string) || "");
  const existingCfg = editFeed?.extractionConfig || {};
  const [schedule, setSchedule] = useState<ScheduleConfig>(extractionConfigToSchedule(existingCfg));
  const [paused, setPaused] = useState((existingCfg.paused as boolean) || false);
  const [fetchVia, setFetchVia] = useState<"firecrawl" | "brightdata">(existingCfg.fetch_via === "brightdata" ? "brightdata" : "firecrawl");
  const [hasBrightDataKey, setHasBrightDataKey] = useState<boolean | null>(null);
  const [hasFirecrawlKey, setHasFirecrawlKey] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  const existingSchema = editFeed?.extractionConfig?.json_schema;
  const [schemaState, setSchemaState] = useState<SchemaState>(existingSchema ? "accepted" : "none");
  const [jsonSchema, setJsonSchema] = useState(existingSchema ? JSON.stringify(existingSchema, null, 2) : "");
  const [sampleData, setSampleData] = useState<unknown>(null);
  const [detectionError, setDetectionError] = useState<string | null>(null);


  useEffect(() => {
    if (!open) return;
    http.get<{ api_keys?: Record<string, unknown> }>("/api/auth/api-keys")
      .then((data) => {
        const hasBrightData = typeof data.api_keys?.brightdata === "string" && !!String(data.api_keys.brightdata).trim();
        const hasFirecrawl = typeof data.api_keys?.firecrawl === "string" && !!String(data.api_keys.firecrawl).trim();
        setHasBrightDataKey(hasBrightData);
        setHasFirecrawlKey(hasFirecrawl);
        if (!editFeed && !hasFirecrawl && hasBrightData) setFetchVia("brightdata");
      })
      .catch(() => {
        setHasBrightDataKey(false);
        setHasFirecrawlKey(false);
      });
  }, [open]);

  if (!open) return null;

  const selectedFetcherReady = fetchVia === "brightdata" ? hasBrightDataKey === true : hasFirecrawlKey === true;
  const canDetect = url.trim().length > 6 && prompt.trim().length > 3 && selectedFetcherReady;

  const handleDetectSchema = async () => {
    if (!canDetect) return;
    setSchemaState("detecting");
    setDetectionError(null);
    setSampleData(null);
    try {
      const fullUrl = url.trim().startsWith("http") ? url.trim() : `https://${url.trim()}`;
      // http throws ApiError carrying the server's error message (same text the
      // shim surfaced via error.message); the catch below handles it identically.
      const data = await http.post<{ schema: object; sampleData: unknown; error?: string }>(
        "/api/stories/propose-schema",
        { url: fullUrl, description: prompt.trim(), fetch_via: fetchVia },
      );
      if (data?.error) throw new Error(data.error);
      setJsonSchema(JSON.stringify(data.schema, null, 2));
      setSampleData(data.sampleData);
      setSchemaState("preview");
    } catch (err: unknown) {
      setDetectionError(errorMessage(err) || "Failed to detect schema");
      setSchemaState("none");
    }
  };

  const handleAcceptSchema = () => setSchemaState("accepted");
  const handleEditSchema = () => setSchemaState("editing");
  const handleRedetect = () => { setSampleData(null); setJsonSchema(""); handleDetectSchema(); };
  const handleDiscardSchema = () => { setSampleData(null); setJsonSchema(""); setSchemaState("none"); };
  const handleFinishEditing = () => setSchemaState("accepted");

  const handleSave = async () => {
    if (!url.trim() || !title.trim() || !prompt.trim()) {
      toast({ title: "Fill in all required fields", variant: "destructive" });
      return;
    }
    if (!selectedFetcherReady) {
      toast({
        title: `${fetchVia === "brightdata" ? "Bright Data" : "Firecrawl"} key required`,
        description: "Add your personal key in Settings → Connections → Provider keys, then retry.",
        variant: "destructive",
      });
      return;
    }
    let parsedSchema: object | null = null;
    if (jsonSchema.trim()) {
      try { parsedSchema = JSON.parse(jsonSchema); }
      catch { toast({ title: "Invalid JSON schema", variant: "destructive" }); return; }
    }
    const fullUrl = url.trim().startsWith("http") ? url.trim() : `https://${url.trim()}`;
    setSaving(true);
    try {
      const user = getCurrentUser();
      if (!user) throw new Error("Not authenticated");

      const extractionConfig: Record<string, unknown> = {
        extraction_prompt: prompt.trim(),
        json_schema: parsedSchema,
        paused,
        fetch_via: fetchVia,
        // Spread the full ScheduleConfig into extraction_config
        ...schedule,
      };

      if (isEdit && editFeed) {
        // The old code REPLACED extraction_config wholesale. The PATCH
        // endpoint's extraction_config_patch only merges (jsonb ||), which can
        // overwrite/null keys but never delete them — so explicitly null every
        // key the old config had that the rebuild drops (e.g. a legacy
        // `schedule` string, or stale keys from older dialog versions).
        const patch: Record<string, unknown> = { ...extractionConfig };
        for (const key of Object.keys(editFeed.extractionConfig || {})) {
          if (!(key in patch)) patch[key] = null;
        }
        await http.patch(`/api/feeds/${editFeed.id}`, {
          title: title.trim(), url: fullUrl,
          category: category.trim() || "Crawlers",
          extraction_config_patch: patch,
        });
        toast({ title: "Crawler updated" });
      } else {
        // user_id is forced from the auth context server-side.
        const data = await http.post<FeedRow>("/api/feeds", {
          title: title.trim(), url: fullUrl,
          category: category.trim() || "Crawlers",
          icon: "🕷️", feed_type: "crawler",
          extraction_config: extractionConfig,
        });
        http.post("/api/feeds/crawl", { feed_id: data.id }).catch(console.error);
        toast({ title: "Crawler added", description: "Initial snapshot being captured…" });
      }
      onAdded();
      onClose();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal label="Add Crawler Dialog" onClose={onClose}><div className="fixed inset-0 z-50 bg-foreground/40 backdrop-blur-sm flex items-end sm:items-center justify-center">
      <div className="bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[92vh] flex flex-col safe-bottom shadow-xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <Globe className="w-5 h-5 text-primary" />
            <h2 className="font-serif text-lg font-semibold">{isEdit ? "Edit Crawler" : "Add Web Crawler"}</h2>
          </div>
          <button onClick={onClose} className="p-1 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <div className="flex items-start gap-2.5 bg-primary/8 border border-primary/20 rounded-lg px-3.5 py-3">
            <Info className="w-4 h-4 text-primary flex-shrink-0 mt-0.5" />
            <p className="text-xs text-foreground/80 leading-relaxed">
              A crawler monitors a webpage on a schedule. When relevant changes are detected, a new article is created summarizing what changed.
            </p>
          </div>

          <div>
            <label className="text-sm font-medium block mb-1.5">Page URL <span className="text-destructive">*</span></label>
            <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/jobs"
              className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary" />
          </div>

          <div>
            <label className="text-sm font-medium block mb-1.5">Name <span className="text-destructive">*</span></label>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Acme Jobs Board"
              className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary" />
          </div>

          <div>
            <label className="text-sm font-medium block mb-1.5">Category</label>
            <input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Crawlers"
              className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary" />
          </div>

          <div>
            <label className="text-sm font-medium block mb-1.5">Page fetcher</label>
            <select
              value={fetchVia}
              onChange={(e) => setFetchVia(e.target.value as "firecrawl" | "brightdata")}
              className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary"
            >
              <option value="firecrawl" disabled={hasFirecrawlKey !== true}>Firecrawl (your key)</option>
              <option value="brightdata" disabled={hasBrightDataKey !== true}>Bright Data (your key)</option>
            </select>
            <p className="text-xs text-muted-foreground mt-1">
              {fetchVia === "brightdata"
                ? "Uses only your personal Bright Data API key and zone; no shared fallback."
                : "Uses only your personal Firecrawl API key; no shared fallback. Use Bright Data when Firecrawl cannot access the page."}
              {fetchVia === "brightdata" && hasBrightDataKey === false && " Add a Bright Data key in Settings → Connections → Provider keys to enable it."}
              {fetchVia === "firecrawl" && hasFirecrawlKey === false && " Add a Firecrawl key in Settings → Connections → Provider keys to enable it."}
            </p>
          </div>

          <div>
            <label className="text-sm font-medium block mb-1.5">What to monitor <span className="text-destructive">*</span></label>
            <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3}
              placeholder="Describe exactly what data you want to track. E.g. 'table with mortgage interest rates', 'job listings for software engineers'"
              className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary resize-none" />
            <p className="text-xs text-muted-foreground mt-1">Be specific — the AI uses this to detect relevant changes and to extract structured data.</p>
          </div>

          {/* Data Structure Card */}
          <div className="border border-border rounded-xl overflow-hidden">
            <div className="px-4 py-3 flex items-center gap-3 bg-secondary/20">
              <Sparkles className="w-4 h-4 text-primary flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium">Structured data extraction</p>
                <p className="text-xs text-muted-foreground">Optionally extract structured JSON on each crawl — enables trend graphs and tables</p>
              </div>
            </div>

            {schemaState === "none" && (
              <div className="px-4 py-4 border-t border-border flex flex-col items-center gap-3 text-center">
                <p className="text-xs text-muted-foreground max-w-xs">Let AI scrape the page and propose a JSON schema based on what you want to track.</p>
                {detectionError && (
                  <div className="w-full flex items-start gap-2 bg-destructive/8 border border-destructive/20 rounded-lg px-3 py-2.5 text-left">
                    <AlertCircle className="w-3.5 h-3.5 text-destructive flex-shrink-0 mt-0.5" />
                    <p className="text-xs text-destructive">{detectionError}</p>
                  </div>
                )}
                <button type="button" onClick={handleDetectSchema} disabled={!canDetect}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-40">
                  <Sparkles className="w-4 h-4" /> Detect data structure
                </button>
                <p className="text-[10px] text-muted-foreground/60">Fill in URL and "What to monitor", and save a key for the selected fetcher first</p>
              </div>
            )}

            {schemaState === "detecting" && (
              <div className="px-4 py-6 border-t border-border flex flex-col items-center gap-3">
                <Loader2 className="w-6 h-6 text-primary animate-spin" />
                <p className="text-sm text-muted-foreground">Scraping page and analysing structure…</p>
              </div>
            )}

            {schemaState === "preview" && sampleData && (
              <div className="border-t border-border px-4 py-4 space-y-3">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-primary flex-shrink-0" />
                  <p className="text-sm font-medium">Schema detected — preview sample extraction</p>
                </div>
                <pre className="text-[10px] bg-secondary rounded-lg p-3 overflow-x-auto max-h-40 text-muted-foreground border border-border/50 leading-relaxed">
                  {JSON.stringify(sampleData, null, 2)}
                </pre>
                <div className="flex gap-2 flex-wrap">
                  <button onClick={handleAcceptSchema} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition-colors">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Use this schema
                  </button>
                  <button onClick={handleEditSchema} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-secondary text-foreground text-xs hover:bg-secondary/80 transition-colors">
                    <Pencil className="w-3.5 h-3.5" /> Edit schema
                  </button>
                  <button onClick={handleRedetect} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-secondary text-foreground text-xs hover:bg-secondary/80 transition-colors">
                    <RefreshCw className="w-3.5 h-3.5" /> Re-detect
                  </button>
                  <button onClick={handleDiscardSchema} className="px-3 py-1.5 rounded-lg text-muted-foreground text-xs hover:bg-secondary/60 transition-colors">Discard</button>
                </div>
              </div>
            )}

            {schemaState === "accepted" && (
              <div className="border-t border-border px-4 py-3 space-y-2">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-primary" />
                  <p className="text-xs text-primary font-medium flex-1">Schema active — structured data will be tracked over time</p>
                  <div className="flex items-center gap-1">
                    <button onClick={handleEditSchema} className="flex items-center gap-1 px-2 py-1 rounded hover:bg-secondary text-xs text-muted-foreground transition-colors">
                      <Pencil className="w-3 h-3" /> Edit
                    </button>
                    <button onClick={handleRedetect} disabled={!canDetect} className="flex items-center gap-1 px-2 py-1 rounded hover:bg-secondary text-xs text-muted-foreground transition-colors disabled:opacity-40">
                      <RefreshCw className="w-3 h-3" /> Re-detect
                    </button>
                    <button onClick={handleDiscardSchema} className="flex items-center gap-1 px-2 py-1 rounded hover:bg-secondary text-xs text-muted-foreground transition-colors">
                      <X className="w-3 h-3" /> Remove
                    </button>
                  </div>
                </div>
              </div>
            )}

            {schemaState === "editing" && (
              <div className="border-t border-border px-4 pb-4 pt-3 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium">Edit JSON schema</p>
                  <button onClick={handleRedetect} disabled={!canDetect} className="flex items-center gap-1 px-2 py-1 rounded hover:bg-secondary text-xs text-muted-foreground transition-colors disabled:opacity-40">
                    <RefreshCw className="w-3 h-3" /> Re-detect
                  </button>
                </div>
                <p className="text-[10px] text-muted-foreground">JSON Schema (draft-07) — used to extract structured data on each crawl.</p>
                <textarea value={jsonSchema} onChange={(e) => setJsonSchema(e.target.value)} rows={8}
                  placeholder={`{\n  "type": "object",\n  "properties": { ... }\n}`}
                  className="w-full text-xs bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono resize-y" />
                <div className="flex gap-2">
                  <button onClick={handleFinishEditing} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition-colors">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Done editing
                  </button>
                  <button onClick={handleDiscardSchema} className="px-3 py-1.5 rounded-lg text-muted-foreground text-xs hover:bg-secondary/60 transition-colors">Remove schema</button>
                </div>
              </div>
            )}
          </div>

          {/* Schedule */}
          <div className="border border-border rounded-xl p-4 space-y-3">
            <label className="text-sm font-medium block">Check schedule</label>
            <SchedulePicker value={schedule} onChange={setSchedule} />
          </div>

          {/* Pause */}
          <div className="flex items-center justify-between px-3.5 py-3 rounded-xl bg-secondary/60 border border-border">
            <div className="flex items-center gap-2.5">
              <span className="text-base">{paused ? "⏸️" : "▶️"}</span>
              <div>
                <p className="text-sm font-medium">{paused ? "Schedule paused" : "Schedule active"}</p>
                <p className="text-xs text-muted-foreground">{paused ? "Crawler won't run automatically until resumed" : "Crawler runs on the selected schedule"}</p>
              </div>
            </div>
            <Switch checked={!paused} onCheckedChange={(v) => setPaused(!v)} className="h-4 w-7" />
          </div>
        </div>

        <div className="flex gap-2 px-5 py-4 border-t border-border flex-shrink-0">
          <button onClick={handleSave} disabled={saving || !url.trim() || !title.trim() || !prompt.trim() || !selectedFetcherReady}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            {isEdit ? "Save changes" : "Add crawler"}
          </button>
          <button onClick={onClose} className="px-4 py-2.5 rounded-xl bg-secondary text-foreground text-sm hover:bg-secondary/80 transition-colors">Cancel</button>
        </div>
      </div>
    </div></Modal>
  );
}
