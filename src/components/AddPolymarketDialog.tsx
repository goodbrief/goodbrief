import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import { useState, useEffect } from "react";
import { X, BarChart3, Loader2, EyeOff, CheckCircle2, ExternalLink, PauseCircle } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { http } from "@/lib/http";
import { useToast } from "@/hooks/use-toast";
import SchedulePicker, { type ScheduleConfig, DEFAULT_SCHEDULE } from "@/components/SchedulePicker";
import type { Feed } from "@/types/rss";

interface Props {
  open: boolean;
  onClose: () => void;
  onAdded: () => void;
  /** When present, the dialog renders in edit mode against an existing polymarket feed. */
  editFeed?: Feed;
}

interface PreviewMarket {
  market_id: string;
  question: string;
  group_title: string | null;
  yes_price: number | null;
  volume_total: number;
  volume_24hr: number;
  closed: boolean;
}

interface PreviewEvent {
  id: string;
  slug: string;
  title: string;
  image: string | null;
  end_date: string | null;
  markets: PreviewMarket[];
}

const POLYMARKET_URL_HINT = "https://polymarket.com/event/<slug>  (paste the URL or just the slug)";

/** Extract a ScheduleConfig from a feed's extraction_config. */
function extractionConfigToSchedule(cfg: Record<string, unknown> | undefined): ScheduleConfig {
  if (!cfg) return { ...DEFAULT_SCHEDULE, frequency: "daily", hour: 8 };
  return {
    frequency: (cfg.frequency as ScheduleConfig["frequency"]) || "daily",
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

export default function AddPolymarketDialog({ open, onClose, onAdded, editFeed }: Props) {
  const { toast } = useToast();
  const isEdit = !!editFeed;
  const existingCfg = (editFeed?.extractionConfig || {}) as Record<string, unknown>;

  const [url, setUrl] = useState(editFeed?.url || "");
  const [title, setTitle] = useState(editFeed?.title || "");
  const [excludeFromAll, setExcludeFromAll] = useState(!!editFeed?.excludeFromAll);
  const [paused, setPaused] = useState(!!existingCfg.paused);
  const [schedule, setSchedule] = useState<ScheduleConfig>(
    isEdit ? extractionConfigToSchedule(existingCfg) : { ...DEFAULT_SCHEDULE, frequency: "daily", hour: 8 },
  );
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<PreviewEvent | null>(null);
  const [error, setError] = useState<string | null>(null);


  // Reset state when the dialog is opened/closed or the editFeed changes.
  useEffect(() => {
    if (!open) return;
    if (isEdit && editFeed) {
      setUrl(editFeed.url);
      setTitle(editFeed.title);
      setExcludeFromAll(!!editFeed.excludeFromAll);
      setPaused(!!editFeed.extractionConfig?.paused);
      setSchedule(extractionConfigToSchedule(editFeed.extractionConfig));
    } else {
      setUrl("");
      setTitle("");
      setExcludeFromAll(false);
      setPaused(false);
      setSchedule({ ...DEFAULT_SCHEDULE, frequency: "daily", hour: 8 });
    }
    setPreview(null);
    setError(null);
  }, [open, editFeed, isEdit]);

  // Live preview when adding (skip in edit mode to avoid noisy reloads).
  useEffect(() => {
    if (!open || isEdit) return;
    const trimmed = url.trim();
    if (!trimmed) { setPreview(null); setError(null); return; }

    let cancelled = false;
    const t = setTimeout(async () => {
      setPreviewing(true); setError(null);
      try {
        const data = await http.get<PreviewEvent>("/api/feeds/polymarket-preview", { query: { url: trimmed } });
        if (cancelled) return;
        setPreview({
          id: String(data.id),
          slug: data.slug,
          title: data.title,
          image: data.image || null,
          end_date: data.end_date || null,
          markets: data.markets || [],
        });
        if (!title) setTitle(data.title);
      } catch (err: unknown) {
        if (!cancelled) {
          setPreview(null);
          const msg = (errorMessage(err) || "").toString();
          setError(
            /not recognizable|paste the event url|event not found/i.test(msg)
              ? msg
              : `Couldn't fetch preview: ${msg}`,
          );
        }
      } finally {
        if (!cancelled) setPreviewing(false);
      }
    }, 350);
    return () => { cancelled = true; clearTimeout(t); };
  }, [url, open, isEdit, title]);

  const handleSaveCreate = async () => {
    if (!preview) return;
    setSaving(true); setError(null);
    try {
      await http.post("/api/feeds/add-polymarket", {
        url: `https://polymarket.com/event/${preview.slug}`,
        exclude_from_all: excludeFromAll,
        schedule: { ...schedule, hour: schedule.hour },
      });
      toast({ title: "Tracking added", description: `${preview.title} — first snapshot generating in the background.` });
      onAdded();
      onClose();
    } catch (err: unknown) {
      setError(errorMessage(err) || "Failed to add");
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!editFeed) return;
    setSaving(true); setError(null);
    try {
      // Merge schedule + paused back into extraction_config via the server-side
      // jsonb || patch. The old code rebuilt the object as {...existingCfg, ...new}
      // which never DROPPED a key, so patching just the changed keys is exactly
      // equivalent — no explicit nulling needed.
      await http.patch(`/api/feeds/${editFeed.id}`, {
        title: title.trim() || editFeed.title,
        exclude_from_all: excludeFromAll,
        extraction_config_patch: {
          frequency: schedule.frequency,
          hour: schedule.hour,
          day_of_week: schedule.day_of_week,
          every_x_days: schedule.every_x_days,
          reference_date: schedule.reference_date,
          monthly_type: schedule.monthly_type,
          day_of_month: schedule.day_of_month,
          week_ordinal: schedule.week_ordinal,
          monthly_day_of_week: schedule.monthly_day_of_week,
          month_interval: schedule.month_interval,
          paused,
        },
      });
      toast({ title: "Saved" });
      onAdded();
      onClose();
    } catch (err: unknown) {
      setError(errorMessage(err) || "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <Modal label="Prediction market" onClose={onClose}><div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="bg-background rounded-2xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between p-4 border-b border-border bg-background">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-primary" />
            <h2 className="text-base font-semibold">
              {isEdit ? "Edit prediction tracker" : "Track a Polymarket event"}
            </h2>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {!isEdit && (
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1.5">Polymarket event URL or slug</label>
              <input
                type="text"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={POLYMARKET_URL_HINT}
                className="w-full text-sm bg-secondary rounded-lg px-3 py-2 outline-none ring-1 ring-transparent focus:ring-primary text-foreground"
                autoFocus
              />
              {previewing && (
                <div className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Loader2 className="w-3 h-3 animate-spin" /> Fetching event…
                </div>
              )}
              {error && <p className="mt-2 text-xs text-destructive">{error}</p>}
            </div>
          )}

          {!isEdit && preview && (
            <div className="border border-border rounded-xl p-3 bg-secondary/40">
              <div className="flex items-start gap-3">
                {preview.image && (
                  <img src={preview.image} alt="" className="w-12 h-12 rounded-lg object-cover flex-shrink-0" />
                )}
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold">{preview.title}</div>
                  <div className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3 h-3 text-green-600" />
                    {preview.markets.length} market{preview.markets.length === 1 ? "" : "s"}
                    {preview.end_date && <span> · resolves {preview.end_date.slice(0, 10)}</span>}
                  </div>
                </div>
                <a
                  href={`https://polymarket.com/event/${preview.slug}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-muted-foreground hover:text-primary inline-flex items-center gap-1"
                >
                  Open <ExternalLink className="w-3 h-3" />
                </a>
              </div>
              <div className="mt-3 space-y-1.5">
                {preview.markets.slice(0, 6).map((m) => (
                  <div key={m.market_id} className="text-xs flex items-baseline gap-2">
                    <div className="flex-1 truncate text-foreground">{m.group_title || m.question}</div>
                    <div className="font-mono text-foreground tabular-nums">
                      {m.yes_price != null ? `${(m.yes_price * 100).toFixed(1)}%` : "—"}
                    </div>
                    <div className="text-muted-foreground tabular-nums w-20 text-right">
                      ${Math.round(m.volume_total).toLocaleString("en-US")}
                    </div>
                  </div>
                ))}
                {preview.markets.length > 6 && (
                  <div className="text-[11px] text-muted-foreground">+ {preview.markets.length - 6} more</div>
                )}
              </div>
            </div>
          )}

          {isEdit && (
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1.5">Title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full text-sm bg-secondary rounded-lg px-3 py-2 outline-none ring-1 ring-transparent focus:ring-primary text-foreground"
              />
              <div className="mt-1.5 text-[11px] text-muted-foreground">
                Event slug: <code className="bg-secondary px-1 rounded">{(existingCfg.event_slug as string) || editFeed?.url}</code>
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1.5">Check-in schedule</label>
            <SchedulePicker
              value={schedule}
              onChange={setSchedule}
              supportedFrequencies={["hourly", "daily", "every_x_days", "weekly"]}
              compact
            />
            <p className="mt-1.5 text-[11px] text-muted-foreground">A snapshot article is emitted on every check-in.</p>
          </div>

          {isEdit && (
            <label className="flex items-center justify-between gap-3 p-3 rounded-lg bg-secondary/40 border border-border">
              <div className="flex items-center gap-2">
                <PauseCircle className="w-4 h-4 text-muted-foreground" />
                <div>
                  <div className="text-sm">{paused ? "Schedule paused" : "Schedule active"}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {paused ? "Won't run automatically until resumed." : "Runs on the chosen schedule."}
                  </div>
                </div>
              </div>
              <Switch checked={!paused} onCheckedChange={(v) => setPaused(!v)} />
            </label>
          )}

          <label className="flex items-center justify-between gap-3 p-3 rounded-lg bg-secondary/40 border border-border">
            <div className="flex items-center gap-2">
              <EyeOff className="w-4 h-4 text-muted-foreground" />
              <div>
                <div className="text-sm">Hide from <em>All</em> view</div>
                <div className="text-[11px] text-muted-foreground">Articles still appear inside this feed.</div>
              </div>
            </div>
            <Switch checked={excludeFromAll} onCheckedChange={setExcludeFromAll} />
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              onClick={onClose}
              className="px-3 py-1.5 text-sm rounded-lg hover:bg-secondary transition-colors text-muted-foreground"
            >
              Cancel
            </button>
            <button
              onClick={isEdit ? handleSaveEdit : handleSaveCreate}
              disabled={(!isEdit && !preview) || saving}
              className="px-3 py-1.5 text-sm rounded-lg bg-primary text-primary-foreground font-medium hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {isEdit ? "Save changes" : "Track this event"}
            </button>
          </div>
        </div>
      </div>
    </div></Modal>
  );
}
