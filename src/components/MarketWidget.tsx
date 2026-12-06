import { tickerError } from "./settings/recap/widgetInputs";
import type { TickerItem } from "@/lib/preferencesApi";
import { defaultTickers as DEFAULT_SYMBOLS } from "@/adapters/registry";
import { Modal } from "@/components/ui/modal";
import { useState, useEffect, useCallback, useRef } from "react";
import { TrendingUp, ChevronDown, RefreshCw, Settings, Plus, X, GripVertical, Check, Eye, EyeOff } from "lucide-react";
import { http } from "@/lib/http";
import { fetchUserPreferences, saveUserPreferences } from "@/lib/preferencesApi";
import { addTickerFeed, removeTickerFeed, updateFeedSettings } from "@/lib/api";
import MarketOffHours, { type MarketOffHoursQuote } from "./MarketOffHours";

// ─── Types ───────────────────────────────────────────────────────────────────

export type { TickerItem } from "@/lib/preferencesApi";
export type Timeframe = "1d" | "1w" | "ytd" | "5y";

interface Quote extends TickerItem {
  price: number | null;
  change: number | null;
  minChange: number | null;
  maxChange: number | null;
  currency: string;
  error?: boolean;
  asOf?: number | null;
  offHours?: MarketOffHoursQuote;
  automaticOffHours?: string;
}

interface MarketWidgetProps {
  editor?: boolean;
  onOpenSettings?: () => void;
  onCloseEditor?: () => void;
  expanded: boolean;
  onToggle: () => void;
  onFeedsChanged?: () => void;
  onSelectFeed?: (feedId: string) => void;
  feeds?: { id: string; url: string; excludeFromAll?: boolean }[];
}

// ─── Defaults ────────────────────────────────────────────────────────────────


const TF_LABELS: Record<Timeframe, string> = { "1d": "1D", "1w": "1W", ytd: "YTD", "5y": "5Y" };
const TF_NOTE: Record<Timeframe, string> = {
  "1d": "vs prev close · quotes may be delayed",
  "1w": "5-day change · quotes may be delayed",
  ytd: "year-to-date · quotes may be delayed",
  "5y": "5-year change · quotes may be delayed",
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function fmt(price: number | null, currency: string, precise = false): string {
  if (price == null) return "—";
  const opts: Intl.NumberFormatOptions =
    price >= 1000 && !precise
      ? { maximumFractionDigits: 0 }
      : price >= 10
      ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
      : { minimumFractionDigits: 4, maximumFractionDigits: 4 };
  return price.toLocaleString("en-US", opts);
}

function fmtPct(v: number | null): string {
  if (v == null) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function TrendBadge({
  change, minChange, maxChange, showMinMax,
}: {
  change: number | null;
  minChange: number | null;
  maxChange: number | null;
  showMinMax: boolean;
}) {
  if (change == null) return <span className="w-16 text-right text-xs text-muted-foreground">—</span>;
  const pos = change >= 0;
  return (
    <div className="flex flex-col items-end gap-0.5 shrink-0">
      <div
        className={`flex items-center justify-center w-16 h-5 rounded-md text-[10px] font-semibold tabular-nums tracking-tight ${
          pos ? "bg-market-up/15 text-market-up" : "bg-market-down/15 text-market-down"
        }`}
      >
        {pos ? "▲" : "▼"} {fmtPct(change)}
      </div>
      {showMinMax && minChange != null && maxChange != null && (
        <div className="flex items-center gap-1 text-[9px] tabular-nums text-muted-foreground/70 leading-none">
          <span className="text-market-down">{fmtPct(minChange)}</span>
          <span>/</span>
          <span className="text-market-up">{fmtPct(maxChange)}</span>
        </div>
      )}
    </div>
  );
}


// ─── Ticker Editor ───────────────────────────────────────────────────────────

interface EditorProps {
  embedded?: boolean;
  tickers: TickerItem[];
  showMinMax: boolean;
  feeds: { id: string; url: string; excludeFromAll?: boolean }[];
  automaticSources: Record<string, string>;
  onChange: (tickers: TickerItem[], showMinMax: boolean, excludeMap: Record<string, boolean>) => Promise<void>;
  onClose: () => void;
}

function tickerFeedUrl(symbol: string) {
  return `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(symbol)}&region=US&lang=en-US`;
}

export function TickerEditor({ embedded = false, tickers, showMinMax: initShowMinMax, feeds, automaticSources, onChange, onClose }: EditorProps) {
  const [list, setList] = useState<TickerItem[]>(tickers);
  const [showMinMax, setShowMinMax] = useState(initShowMinMax);
  const [symbol, setSymbol] = useState("");
  const [label, setLabel] = useState("");
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const [checks, setChecks] = useState<Record<string, { symbol: string; label?: string; error?: string }>>({});
  const [checking, setChecking] = useState<Record<string, boolean>>({});
  const editVersion = useRef(0);
  const dragIdx = useRef<number | null>(null);

  // Build initial excludeFromAll map from current feeds
  const initExcludeMap = () => {
    const map: Record<string, boolean> = {};
    for (const t of tickers) {
      const feed = feeds.find(f => f.url === tickerFeedUrl(t.symbol));
      map[t.symbol] = feed?.excludeFromAll ?? true; // default: excluded
    }
    return map;
  };
  const [excludeMap, setExcludeMap] = useState<Record<string, boolean>>(initExcludeMap);

  const add = () => {
    const s = symbol.trim().toUpperCase();
    const l = label.trim() || s;
    const error = tickerError(s, list);
    if (error) { setErr(error); return; }
    setList((prev) => [...prev, { symbol: s, label: l, type: "stock" }]);
    setExcludeMap((prev) => ({ ...prev, [s]: true })); // new tickers excluded by default
    setSymbol(""); setLabel(""); setErr("");
  };

  const remove = (idx: number) => {
    const sym = list[idx].symbol;
    setList((prev) => prev.filter((_, i) => i !== idx));
    setExcludeMap((prev) => { const next = { ...prev }; delete next[sym]; return next; });
  };

  const updateOffHours = (idx: number, patch: Partial<TickerItem>) => {
    editVersion.current++;
    setList(prev => prev.map((item, i) => i === idx ? { ...item, ...patch } : item));
    setErr("");
  };
  const checkFuture = async (ticker: TickerItem) => {
    const symbol = ticker.futuresSymbol?.trim().toUpperCase() ?? "";
    if (!/^[A-Z0-9^=.-]{1,40}$/.test(symbol) || symbol === ticker.symbol.toUpperCase()) {
      setChecks(prev => ({ ...prev, [ticker.symbol]: { symbol, error: "Enter a separate Yahoo futures symbol, such as ES=F." } }));
      return false;
    }
    setChecking(prev => ({ ...prev, [ticker.symbol]: true }));
    try {
      const result = await http.post<{ symbol: string; label: string }>("/api/admin/market-data/validate-future", { symbol });
      setChecks(prev => ({ ...prev, [ticker.symbol]: { symbol, label: result.label } }));
      return true;
    } catch {
      setChecks(prev => ({ ...prev, [ticker.symbol]: { symbol, error: "Could not verify a futures instrument. Check the symbol and try again." } }));
      return false;
    } finally {
      setChecking(prev => ({ ...prev, [ticker.symbol]: false }));
    }
  };
  const save = async () => {
    setSaving(true); setErr("");
    const version = editVersion.current;
    try {
      for (const ticker of list.filter(t => t.offHoursMode === "custom")) {
        if (!await checkFuture(ticker)) { setErr("Check the custom futures symbol before saving."); return; }
      }
      if (version !== editVersion.current) { setErr("Your choices changed during validation. Save again."); return; }
      const normalized = list.map(({ futuresSymbol, ...t }) => ({ ...t,
        ...(t.offHoursMode === "custom" ? { futuresSymbol: futuresSymbol!.trim().toUpperCase() } : {}),
      }));
      await onChange(normalized, showMinMax, excludeMap);
      onClose();
    } catch { setErr("Watchlist could not be saved. Your changes are still here; try again."); }
    finally { setSaving(false); }
  };

  return (
    <Modal enabled={!embedded} label="Edit watchlist" onClose={onClose} closeDisabled={saving}><div role={embedded ? "region" : "dialog"} aria-modal={embedded ? undefined : true} aria-label="Edit watchlist" className={embedded ? "min-h-0 flex flex-1 flex-col" : "fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-foreground/40 backdrop-blur-sm"}>
      <div data-testid="watchlist-panel" className={embedded ? "min-h-0 flex flex-1 flex-col" : "bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-sm flex flex-col max-h-[85dvh] overflow-hidden shadow-lg"}>
        {/* Header */}
        {!embedded && <div className="flex items-center justify-between px-4 py-3 border-b border-border shrink-0">
          <h3 className="font-serif font-semibold text-base">Edit Watchlist</h3>
          <button onClick={onClose} disabled={saving} aria-label="Close watchlist" className="p-1 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-4 h-4 text-muted-foreground" />
          </button>
        </div>}

        {/* A normal flex item owns scrolling. Native fieldset sizing must not
            determine the scroll boundary or let rows paint behind the footer. */}
        <div data-testid="watchlist-scroll-region" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <fieldset disabled={saving} aria-label="Watchlist settings" className="min-w-0 border-0 m-0 p-0">
          <div className="px-4 py-2 space-y-1">
          {list.map((t, i) => (
            <div
              key={t.symbol}
              draggable={!saving}
              onDragStart={() => { dragIdx.current = i; }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                const from = dragIdx.current;
                if (from == null || from === i) return;
                setList((prev) => {
                  const next = [...prev];
                  const [item] = next.splice(from, 1);
                  next.splice(i, 0, item);
                  return next;
                });
                dragIdx.current = null;
              }}
              className="flex flex-col gap-2 px-2 py-2.5 border-b border-border/60 last:border-0 group"
            >
              <div className="flex items-center gap-2">
                <GripVertical className="w-3.5 h-3.5 text-muted-foreground/50 shrink-0" />
                <div className="flex-1 min-w-0">
                  <span className="text-xs font-semibold text-foreground">{t.label}</span>
                  <span className="text-[10px] text-muted-foreground ml-1.5">{t.symbol}</span>
                </div>
                <button
                  onClick={() => remove(i)}
                  aria-label={`Remove ${t.label}`}
                  className="p-1 rounded hover:bg-destructive/10 hover:text-destructive transition-colors text-muted-foreground"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="ml-5 space-y-1.5" draggable={false} onDragStart={e => e.stopPropagation()}>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor={`off-hours-${i}`} className="text-[11px] text-muted-foreground">Off-hours</label>
                  <select id={`off-hours-${i}`} aria-label={`Off-hours for ${t.label}`} value={t.offHoursMode ?? "auto"}
                    onChange={e => updateOffHours(i, { offHoursMode: e.target.value as TickerItem["offHoursMode"] })}
                    className="max-w-[65%] rounded-md border border-border bg-background px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary">
                    <option value="auto">Automatic</option>
                    <option value="off">Off</option>
                    <option value="custom">Custom futures / proxy</option>
                  </select>
                </div>
                {(t.offHoursMode ?? "auto") === "auto" && <p className="text-[10px] leading-relaxed text-muted-foreground">
                  {automaticSources[t.symbol] ?? "Provider-supported extended hours or a verified index mapping."}
                </p>}
                {t.offHoursMode === "custom" && <>
                  <div className="flex min-w-0 gap-2">
                    <input aria-label={`Futures symbol for ${t.label}`} value={t.futuresSymbol ?? ""}
                      onChange={e => updateOffHours(i, { futuresSymbol: e.target.value.toUpperCase() })}
                      maxLength={40} placeholder="e.g. ES=F" autoCapitalize="characters" spellCheck={false}
                      className="min-w-0 flex-1 rounded-md bg-secondary px-2 py-1.5 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary" />
                    <button type="button" disabled={checking[t.symbol]} onClick={() => void checkFuture(t)} className="px-2 text-xs text-primary disabled:text-muted-foreground">
                      {checking[t.symbol] ? "Checking…" : "Check"}
                    </button>
                  </div>
                  <p aria-live="polite" className={`text-[10px] leading-relaxed ${checks[t.symbol]?.symbol === t.futuresSymbol?.trim().toUpperCase() && checks[t.symbol]?.error ? "text-destructive" : "text-muted-foreground"}`}>
                    {checks[t.symbol] && checks[t.symbol].symbol === t.futuresSymbol?.trim().toUpperCase()
                      ? checks[t.symbol].error ?? `${checks[t.symbol].label} · custom proxy for ${t.symbol}`
                      : "Choose a Yahoo futures symbol. Custom pairings are always labelled as proxies."}
                  </p>
                </>}
              </div>
              {/* Per-ticker show-in-all toggle */}
              <div className="flex items-center gap-2 ml-5 cursor-default" onClick={(e) => e.stopPropagation()}>
                {excludeMap[t.symbol] ? (
                  <EyeOff className="w-3 h-3 text-muted-foreground/50 shrink-0" />
                ) : (
                  <Eye className="w-3 h-3 text-muted-foreground/50 shrink-0" />
                )}
                <span className="text-[10px] text-muted-foreground flex-1">Show in All Articles</span>
                <button
                  onClick={() => setExcludeMap((prev) => ({ ...prev, [t.symbol]: !prev[t.symbol] }))}
                  className={`relative w-8 h-4 rounded-full transition-colors shrink-0 ${
                    !excludeMap[t.symbol] ? "bg-primary" : "bg-muted-foreground/30"
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 w-3 h-3 rounded-full bg-background shadow transition-transform ${
                      !excludeMap[t.symbol] ? "translate-x-4" : "translate-x-0"
                    }`}
                  />
                </button>
              </div>
            </div>
          ))}
          {list.length === 0 && <p className="text-xs text-muted-foreground text-center py-4">No tickers yet</p>}
          </div>

        {/* Add row */}
        <div className="px-4 pb-2 pt-2 border-t border-border shrink-0 space-y-2">
          <div className="flex gap-2">
            <input
              value={symbol}
              disabled={saving}
              onChange={(e) => setSymbol(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && add()}
              placeholder="Symbol (e.g. AAPL)"
              className="min-w-0 flex-1 text-xs bg-secondary rounded-lg px-3 py-2 outline-none ring-1 ring-transparent focus:ring-primary"
            />
            <input
              value={label}
              disabled={saving}
              maxLength={120}
              onChange={(e) => setLabel(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && add()}
              placeholder="Label (optional)"
              className="min-w-0 flex-1 text-xs bg-secondary rounded-lg px-3 py-2 outline-none ring-1 ring-transparent focus:ring-primary"
            />
            <button onClick={add} disabled={saving} aria-label="Add ticker" className="p-2 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors shrink-0">
              <Plus className="w-4 h-4" />
            </button>
          </div>
          {err && <p role="alert" className="text-xs text-destructive">{err}</p>}
          <p className="text-[10px] text-muted-foreground">
            Yahoo Finance symbols: stocks (AAPL), ETFs (SPY), indices (^GSPC), FX (EURUSD=X), crypto (BTC-USD)
          </p>
        </div>

        {/* Global toggle row */}
        <div className="px-4 py-2 border-t border-border shrink-0 flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-foreground">Show min / max range</p>
            <p className="text-[10px] text-muted-foreground">Display period low/high % below current change</p>
          </div>
          <button
            onClick={() => setShowMinMax((v) => !v)}
            disabled={saving}
            className={`relative w-9 h-5 rounded-full transition-colors shrink-0 ${
              showMinMax ? "bg-primary" : "bg-muted-foreground/30"
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-background shadow transition-transform ${
                showMinMax ? "translate-x-4" : "translate-x-0"
              }`}
            />
          </button>
        </div>

          </fieldset>
        </div>

        {/* Footer */}
        <div data-testid="watchlist-footer" className="flex gap-2 border-t border-border bg-background px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 shrink-0">
          <button onClick={onClose} disabled={saving} className="flex-1 py-2 rounded-lg border border-border text-sm text-muted-foreground hover:bg-secondary transition-colors">
            Cancel
          </button>
          <button onClick={() => void save()} disabled={saving} className="flex-1 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors flex items-center justify-center gap-1.5 disabled:opacity-60">
            <Check className="w-3.5 h-3.5" /> {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div></Modal>
  );
}


export default function MarketWidget({ editor = false, onOpenSettings, onCloseEditor, expanded, onToggle, onFeedsChanged, onSelectFeed, feeds = [] }: MarketWidgetProps) {
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [loading, setLoading] = useState(false);
  const [timeframe, setTimeframe] = useState<Timeframe>("ytd");
  const [tickers, setTickers] = useState<TickerItem[]>(DEFAULT_SYMBOLS);
  const [showMinMax, setShowMinMax] = useState(true);
  const [showEditor, setShowEditor] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const fetchedFor = useRef<string>("");
  const fetchedAt = useRef(0);
  const requestId = useRef(0);
  const pending = useRef<{ key: string; id: number } | null>(null);

  // Load persisted prefs once, and backfill feeds for all tickers
  useEffect(() => {
    fetchUserPreferences().then((p) => {
      const mw = p.market_watchlist;
      const loadedTickers: TickerItem[] = mw?.tickers ?? DEFAULT_SYMBOLS;
      setTickers(loadedTickers);
      if (mw?.timeframe) setTimeframe(mw.timeframe);
      if (mw?.showMinMax !== undefined) setShowMinMax(mw.showMinMax);
      // Backfill: ensure every ticker has a feed (no-op if already exists)
      if (!editor) Promise.allSettled(loadedTickers.map((t) => addTickerFeed(t.symbol, t.label)))
        .then(() => onFeedsChanged?.())
        .catch(console.error);
      setPrefsLoaded(true);
    }).catch(() => { setLoadFailed(true); setPrefsLoaded(true); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps


  const fetchData = useCallback(async (symbols: TickerItem[], tf: Timeframe, force = false) => {
    const key = JSON.stringify([tf, symbols]);
    if (pending.current?.key === key) return;
    if (!force && fetchedFor.current === key && Date.now() - fetchedAt.current < 60_000) return;
    const id = ++requestId.current;
    pending.current = { key, id };
    if (fetchedFor.current !== key) setQuotes([]);
    setLoading(true);
    try {
      const data = await http.post<{ quotes: Quote[] }>("/api/admin/market-data", {
        symbols,
        timeframe: tf,
      });
      if (id !== requestId.current) return;
      setQuotes(data.quotes ?? []);
      fetchedFor.current = key;
      fetchedAt.current = Date.now();
    } catch (e) {
      console.error("Market data error", e);
    } finally {
      if (id === requestId.current) {
        pending.current = null;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if ((expanded || editor) && prefsLoaded && !loadFailed && tickers.length) fetchData(tickers, timeframe);
  }, [expanded, editor, loadFailed, prefsLoaded, tickers, timeframe]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => { requestId.current++; pending.current = null; }, []);

  // Only the visible, expanded 1D widget polls. Other tabs retain on-demand reads.
  useEffect(() => {
    if (!expanded || !prefsLoaded || timeframe !== "1d") return;
    const refresh = () => {
      if (document.visibilityState !== "hidden") void fetchData(tickers, "1d", true);
    };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [expanded, prefsLoaded, timeframe, tickers, fetchData]);

  const persistPrefs = useCallback((t: TickerItem[], tf: Timeframe, smm: boolean) => {
    saveUserPreferences({ market_watchlist: { tickers: t, timeframe: tf, showMinMax: smm } }).catch(console.error);
  }, []);

  const handleEditorSave = async (newTickers: TickerItem[], newShowMinMax: boolean, excludeMap: Record<string, boolean>) => {
    // Confirm durable preferences before changing the visible watchlist or feed settings.
    await saveUserPreferences({ market_watchlist: { tickers: newTickers, timeframe, showMinMax: newShowMinMax } });
    // Sync RSS feeds: add for new tickers, remove for deleted, update exclude_from_all for existing
    const oldSymbols = new Set(tickers.map((t) => t.symbol));
    const newSymbols = new Set(newTickers.map((t) => t.symbol));
    const added = newTickers.filter((t) => !oldSymbols.has(t.symbol));
    const removed = tickers.filter((t) => !newSymbols.has(t.symbol));

    Promise.allSettled([
      ...added.map((t) => addTickerFeed(t.symbol, t.label)),
      ...removed.map((t) => removeTickerFeed(t.symbol)),
      // Update exclude_from_all for all feeds that already exist
      ...newTickers.map((t) => {
        const feed = feeds.find(f => f.url === tickerFeedUrl(t.symbol));
        if (feed && feed.excludeFromAll !== (excludeMap[t.symbol] ?? true)) {
          return updateFeedSettings(feed.id, { exclude_from_all: excludeMap[t.symbol] ?? true });
        }
        return Promise.resolve();
      }),
    ]).then(() => onFeedsChanged?.()).catch(console.error);

    if (editor) window.dispatchEvent(new Event("goodbrief:watchlist-changed"));
    setTickers(newTickers);
    setShowMinMax(newShowMinMax);
    fetchedFor.current = "";
  };

  const handleTimeframeChange = (tf: Timeframe) => {
    setTimeframe(tf);
    fetchedFor.current = "";
    persistPrefs(tickers, tf, showMinMax);
  };


  if (editor && (!prefsLoaded || loadFailed)) return <p role="status" className="p-4">{loadFailed ? "Could not load watchlist." : "Loading watchlist…"}</p>;
  return (
    <>
      {!editor && <div className="pt-4">
        {/* Header row */}
        <div className="flex items-center">
          <button
            onClick={onToggle}
            className="flex-1 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground"
          >
            <TrendingUp className="w-3 h-3" />
            Markets
            <ChevronDown className={`w-3 h-3 ml-auto transition-transform ${expanded ? "" : "-rotate-90"}`} />
          </button>
          {expanded && (
            <>
              <button
                onClick={() => fetchData(tickers, timeframe, true)}
                disabled={loading}
                className="p-1 rounded hover:bg-secondary transition-colors"
                title="Refresh"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-muted-foreground ${loading ? "animate-spin" : ""}`} />
              </button>
              <button
                onClick={onOpenSettings ?? (() => setShowEditor(true))}
                className="p-1 mr-2 rounded hover:bg-secondary transition-colors"
                title="Edit watchlist"
              >
                <Settings className="w-3.5 h-3.5 text-muted-foreground" />
              </button>
            </>
          )}
        </div>

        {expanded && (
          <div className="mt-1 px-1">
            {/* Timeframe tabs */}
            <div className="flex gap-1 px-2 mb-2">
              {(["1d", "1w", "ytd", "5y"] as Timeframe[]).map((tf) => (
                <button
                  key={tf}
                  aria-pressed={timeframe === tf}
                  onClick={() => handleTimeframeChange(tf)}
                  className={`flex-1 py-1 rounded-md text-[10px] font-semibold uppercase tracking-wide transition-colors ${
                    timeframe === tf
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-secondary"
                  }`}
                >
                  {TF_LABELS[tf]}
                </button>
              ))}
            </div>

            {/* Quotes */}
            {loading && quotes.length === 0 ? (
              <div className="space-y-1.5 px-2 py-1">
                {[...Array(tickers.length || 6)].map((_, i) => (
                  <div key={i} className="flex justify-between items-center animate-pulse">
                    <div className="h-3 bg-muted rounded w-16" />
                    <div className="h-5 bg-muted rounded w-14" />
                  </div>
                ))}
              </div>
            ) : (
              <div className="divide-y divide-border/40">
                {quotes.map((q) => {
                  const tickerUrl = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(q.symbol)}&region=US&lang=en-US`;
                  const tickerFeed = feeds.find((f) => f.url === tickerUrl);
                  return (
                    <div
                      key={q.symbol}
                      onClick={() => tickerFeed && onSelectFeed?.(tickerFeed.id)}
                      className={`px-2 py-1.5 rounded-md transition-colors ${
                        tickerFeed && onSelectFeed ? "cursor-pointer hover:bg-secondary/60" : "hover:bg-secondary/40"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <p title={`${q.label} (${q.symbol})${timeframe === "1d" ? " · regular session vs previous close" : ""}`}
                            className="flex min-w-0 items-baseline gap-1 text-xs font-semibold text-foreground leading-tight">
                            <span className="truncate">{q.label}</span>
                            {q.label.toUpperCase() !== q.symbol.toUpperCase() &&
                              <span className="max-w-20 shrink-0 truncate text-[9px] font-normal text-muted-foreground">{q.symbol}</span>}
                          </p>
                          <p className="text-[10px] text-muted-foreground leading-tight tabular-nums">
                            {q.price != null ? fmt(q.price, q.currency) : "—"}
                          </p>
                        </div>
                        <TrendBadge
                          change={q.change}
                          minChange={q.minChange}
                          maxChange={q.maxChange}
                          showMinMax={showMinMax}
                        />
                      </div>
                      {timeframe === "1d" && q.offHoursMode !== "off" && <MarketOffHours quote={q.offHours} />}
                    </div>
                  );
                })}
                {quotes.length === 0 && !loading && (
                  <p className="text-xs text-muted-foreground text-center py-3">No data</p>
                )}
              </div>
            )}
            <p className="text-[9px] text-muted-foreground/50 px-2 pt-1 pb-0.5">{TF_NOTE[timeframe]}</p>
          </div>
        )}
      </div>}

      {(editor || showEditor) && (
        <TickerEditor
          embedded={editor}
          tickers={tickers}
          automaticSources={Object.fromEntries(quotes.filter(q => q.automaticOffHours).map(q => [q.symbol, q.automaticOffHours!]))}
          showMinMax={showMinMax}
          feeds={feeds}
          onChange={handleEditorSave}
          onClose={onCloseEditor ?? (() => setShowEditor(false))}
        />
      )}
    </>
  );
}
