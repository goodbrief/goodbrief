import { scheduleTimeZone } from "@/lib/scheduleTimeZone";
import { errorMessage } from "@/lib/errorMessage";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { http } from "@/lib/http";
import { patchExtractionConfig } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import type { Feed } from "@/types/rss";

type Polling = { frequency: "hourly" | "twice_daily" | "daily" | "manual"; hours?: number[] };
type Usage = { rows: { requests: number; failures: number; news: number; posts: number; users: number; media: number; new_articles: number; updated_articles: number; unchanged_articles: number }[] };
const input = "w-full min-h-9 rounded-md border border-input bg-background px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export default function XSourceControls({ feed, onFeedsChanged }: { feed: Feed; onFeedsChanged: () => void }) {
  const { toast } = useToast();
  const config = feed.extractionConfig || {};
  const news = feed.feedSubtype === "news" || feed.url.startsWith("x-news://");
  const savedPolling: Polling = (config.x_polling as Polling | undefined) || { frequency: "hourly" };
  const [polling, setPolling] = useState<Polling>(savedPolling);
  const [freshness, setFreshness] = useState(String(config.news_freshness || "complete"));
  const [saving, setSaving] = useState(false);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [usageError, setUsageError] = useState(false);
  const [apiUnavailable, setApiUnavailable] = useState(false);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    setPolling((feed.extractionConfig?.x_polling as Polling | undefined) || { frequency: "hourly" });
    setFreshness(String(feed.extractionConfig?.news_freshness || "complete"));
  }, [feed.id, feed.extractionConfig]);

  const loadUsage = async () => {
    setLoading(true); setUsageError(false); setApiUnavailable(false);
    try { setUsage(await http.get<Usage>("/api/feeds/x/usage", { query: { days: 30, feed_id: feed.id } })); }
    catch (error) {
      setUsageError(true);
      setApiUnavailable(Boolean(error && typeof error === "object" && "status" in error && error.status === 404));
    }
    finally { setLoading(false); }
  };
  const save = async () => {
    // A frontend can arrive before the gated API rollout. Do not persist a
    // cadence that an older backend would silently ignore.
    if (!usage || apiUnavailable || loading) return;
    setSaving(true);
    try {
      await patchExtractionConfig(feed.id, { x_polling: polling, ...(news ? { news_freshness: freshness } : {}) });
      toast({ title: "X sync settings saved" }); onFeedsChanged();
    } catch (error: unknown) { toast({ title: "Could not save X settings", description: errorMessage(error), variant: "destructive" }); }
    finally { setSaving(false); }
  };
  const totals = usage?.rows.reduce((a, r) => ({ requests: a.requests+r.requests, news:a.news+r.news, posts:a.posts+r.posts, users:a.users+r.users, media:a.media+r.media, failures:a.failures+r.failures,
    new_articles:a.new_articles+r.new_articles,updated_articles:a.updated_articles+r.updated_articles,unchanged_articles:a.unchanged_articles+r.unchanged_articles }),
    { requests:0,news:0,posts:0,users:0,media:0,failures:0,new_articles:0,updated_articles:0,unchanged_articles:0 });
  const names = { hourly:"Hourly", twice_daily:"Twice daily", daily:"Daily", manual:"Manual only" };

  return <details className="py-1 text-xs" open={expanded} onToggle={event => {
    const open = event.currentTarget.open; setExpanded(open);
    if (open && !usage && !loading && !usageError) void loadUsage();
  }}>
    <summary className="cursor-pointer py-2 font-medium">Sync &amp; API usage <span className="font-normal text-muted-foreground">· {names[savedPolling.frequency]}</span></summary>
    <div className="space-y-3 pt-1">
      <label className="block space-y-1"><span>Automatic sync</span>
        <select className={input} value={polling.frequency} disabled={saving} aria-label={`X sync frequency for ${feed.title}`} onChange={event => {
          const frequency = event.target.value as Polling["frequency"];
          setPolling({ frequency, ...(frequency === "daily" ? { hours: [5] } : frequency === "twice_daily" ? { hours: [5,16] } : {}) });
        }}>
          <option value="hourly">Hourly</option><option value="twice_daily">Twice daily</option><option value="daily">Daily</option><option value="manual">Manual only</option>
        </select>
      </label>
      {["daily","twice_daily"].includes(polling.frequency) && <div className="flex flex-wrap gap-2">
        {(polling.hours || (polling.frequency === "daily" ? [5] : [5,16])).map((hour, index, hours) => <label key={index} className="flex-1 space-y-1">
          <span>{index === 0 ? "First check" : "Second check"}</span>
          <select className={input} aria-label={`X check ${index+1} hour for ${feed.title}`} disabled={saving} value={hour} onChange={event => setPolling({ ...polling, hours: hours.map((h, i) => i === index ? Number(event.target.value) : h) })}>
            {Array.from({ length:24 },(_,h) => <option key={h} value={h}>{String(h).padStart(2,"0")}:00</option>)}
          </select>
        </label>)}
      </div>}
      <p className="text-[11px] text-muted-foreground">{scheduleTimeZone}. Missed checks catch up. Sync now bypasses this schedule and may incur X charges.</p>
      {news && <label className="block space-y-1"><span>News coverage</span>
        <select className={input} aria-label={`X News coverage for ${feed.title}`} value={freshness} disabled={saving} onChange={event => setFreshness(event.target.value)}>
          <option value="complete">Full seven-day window</option>
          <option value="recent">Recent: 48 hours + weekly seven-day catch-up</option>
        </select>
        <span className="block text-[11px] text-muted-foreground">Recent mode expands after downtime and rechecks seven days weekly. Older updates can arrive later; lower cost is not guaranteed. Your {String(config.max_results || 10)}-story limit is unchanged.</span>
      </label>}
      <Button size="sm" variant="outline" disabled={!usage || apiUnavailable || loading || saving || polling.hours?.length === 2 && polling.hours[0] === polling.hours[1]} onClick={save}>{saving ? "Saving…" : "Save X settings"}</Button>
      <div className="border-t border-border pt-3 space-y-1 text-[11px] text-muted-foreground" aria-live="polite">
        <div className="flex items-center justify-between"><span className="font-medium text-foreground">API usage · last 30 UTC days</span><button className="underline disabled:opacity-50" disabled={loading} onClick={() => void loadUsage()}>Refresh</button></div>
        {loading ? <p>Loading usage…</p> : apiUnavailable ? <p>These controls need the updated GoodBrief API. Your existing sync settings remain unchanged. Refresh after the backend update.</p> : usageError ? <p>Usage could not be loaded. Refresh to retry before saving new settings.</p> : totals && (totals.requests ? <>
          <p>{totals.requests.toLocaleString()} request attempts · {totals.failures.toLocaleString()} failed</p>
          <p>{totals.news.toLocaleString()} News objects · {totals.posts.toLocaleString()} posts · {totals.users.toLocaleString()} users · {totals.media.toLocaleString()} media returned</p>
          {news && <p>{totals.new_articles.toLocaleString()} added · {totals.updated_articles.toLocaleString()} updated · {totals.unchanged_articles.toLocaleString()} already stored unchanged</p>}
        </> : <p>No tracked requests yet.</p>)}
        <p>Tracked since this feature was enabled. Returned objects include repeats—not unique billable units or your X invoice.</p>
      </div>
    </div>
  </details>;
}
