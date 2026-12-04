import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import type { EnrichmentResponse, StoryRunsPage } from "@/types/stories";
import { errorMessage } from "@/lib/errorMessage";
import { useState, useEffect, useCallback,useRef } from "react";
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
  ResponsiveContainer, ReferenceLine,
} from "recharts";
import { metricCheckTime } from "@/lib/readerCalendar";
import { format, parseISO } from "date-fns";
import {
  TrendingUp, TrendingDown, Minus, Plus, Trash2, Loader2,
  ExternalLink, Zap, RefreshCw, Pencil, Check, X, Bot
} from "lucide-react";
import { fetchMetricValues, addMetricValue, deleteMetricValue, fetchStories } from "@/lib/storiesApi";
import { http } from "@/lib/http";
import { parseMetricDimensions } from "@/lib/metricDimensions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import type { Story, StoryMetricValue } from "@/types/stories";

interface Props {
  story: Story;
  onStoryUpdated: () => void;
  datasetKey?: string;
}

function formatValue(value: number, unit: string, valueType: string): string {
  const cfg = { maximumFractionDigits: 3 };
  const formatted = value.toLocaleString("en-US", cfg);
  if (valueType === "percentage") return `${formatted}${unit || "%"}`;
  if (unit) return `${formatted} ${unit}`;
  return formatted;
}

function deltaColor(delta: number | null, goal: string): string {
  if (delta === null) return "text-muted-foreground";
  if (delta === 0) return "text-muted-foreground";
  const positive = delta > 0;
  if (goal === "neutral") return positive ? "text-blue-500" : "text-orange-500";
  if (goal === "up") return positive ? "text-emerald-500" : "text-destructive";
  if (goal === "down") return positive ? "text-destructive" : "text-emerald-500";
  return "text-muted-foreground";
}

function seriesColor(goal: string): string {
  if (goal === "up") return "hsl(var(--primary))";
  if (goal === "down") return "hsl(var(--destructive))";
  return "hsl(var(--primary))";
}

interface ChartRow {
  isoDate: string;
  timestamp: number;
  date: string;
  sourceLabels: Record<string, string>;
  [key: string]: string | number | Record<string, string>;
}

interface ChartTooltipProps {
  active?: boolean;
  payload?: { value: number; name: string; dataKey: string; color?: string; payload?: ChartRow }[];
  label?: number | string;
  unit: string;
  valueType: string;
}

const CustomTooltip = ({ active, payload, label, unit, valueType }: ChartTooltipProps) => {
  if (!active || !payload?.length) return null;
  const visible = payload.filter((entry) => entry?.value !== undefined && entry?.value !== null);
  return (
    <div className="bg-popover border border-border rounded-lg px-3 py-2 shadow-lg text-xs">
      <p className="text-muted-foreground mb-1">{typeof label === "number" ? format(new Date(label), "d MMM yyyy") : label}</p>
      {visible.map((entry) => (
        <div key={entry.dataKey} className="mt-1">
          <p className="font-semibold text-foreground text-sm" style={{ color: entry.color }}>
            {visible.length > 1 ? `${entry.name}: ` : ""}{formatValue(entry.value, unit, valueType)}
          </p>
          {entry.payload?.sourceLabels?.[entry.dataKey] && (
            <p className="text-muted-foreground truncate max-w-[240px]">{entry.payload.sourceLabels[entry.dataKey]}</p>
          )}
        </div>
      ))}
    </div>
  );
};

const DIMENSION_COLORS = ["#2563eb", "#dc2626", "#16a34a", "#9333ea", "#ea580c", "#0891b2", "#4f46e5", "#be185d"];

export default function MetricStoryView({ story, onStoryUpdated }: Props) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const { toast } = useToast();
  const datasets = story.metricConfig ? [{ ...story.metricConfig, key: "main" }, ...(story.metricConfig.datasets || [])] : [];
  const addChart = async () => {
    if (!title.trim()) return;
    try {
      await http.put(`/api/stories/${story.id}/metric-datasets/${story.metricConfig?`d${crypto.randomUUID().replace(/-/g, "")}`:"main"}`, {
        title: title.trim(), unit: "number", definition: "Define the exact measure and scope before enabling automatic research.", geography: "", preferredSources: "", frequency: "monthly", valueType: "absolute", directionGoal: "neutral", dataSource: "manual", dimensions: [],
      });
      setAdding(false); setTitle(""); onStoryUpdated();
    } catch (error: unknown) { toast({ title: "Could not add chart", description: errorMessage(error), variant: "destructive" }); }
  };
  return <div className="w-full px-4 md:px-8 py-6 space-y-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-muted-foreground">{datasets.length} {datasets.length === 1 ? "dataset" : "datasets"} · Independent sources and units. Missing values are not zero.</p>
      {datasets.length < 8 && <Button variant="outline" size="sm" onClick={() => setAdding(!adding)}><Plus className="w-4 h-4 mr-1" />Add chart</Button>}
    </div>
    {adding && <div className="flex gap-2"><Input aria-label="New chart title" value={title} onChange={e => setTitle(e.target.value)} placeholder="Chart title, e.g. National AI compute — MIIT" /><Button onClick={addChart}>Create</Button></div>}
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
      {datasets.map((dataset, index) => <section key={dataset.key} className={index === 0 ? "xl:col-span-2" : "min-w-0"}>
        <MetricDatasetPanel story={{ ...story, metricConfig: dataset as Story["metricConfig"] }} datasetKey={dataset.key} onStoryUpdated={onStoryUpdated} />
      </section>)}
    </div>
  </div>;
}

function MetricDatasetPanel({ story, onStoryUpdated, datasetKey = "main" }: Props) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const [hiddenSeries, setHiddenSeries] = useState<string[]>([]);
  const { toast } = useToast();
  const cfg = story.metricConfig;
  const unit = cfg?.unit || "";
  const valueType = cfg?.valueType || "absolute";
  const goal = cfg?.directionGoal || "neutral";

  const [observations, setValues] = useState<StoryMetricValue[]>([]);
  const values=observations.filter(v=>v.eligibleForChart!==false);
  const [loading, setLoading] = useState(true);

  // Manual add form — open by default when no data yet
  const [showAdd, setShowAdd] = useState(false);
  const [addValue, setAddValue] = useState("");
  const [addDate, setAddDate] = useState(new Date().toISOString().split("T")[0]);
  const [addSource, setAddSource] = useState("");
  const [addSourceUrl, setAddSourceUrl] = useState("");
  const [addPeriodLabel, setAddPeriodLabel] = useState(""); // e.g. "Q4 2024" or "2024"
  const [addNotes, setAddNotes] = useState("");
  const [addDimension, setAddDimension] = useState(cfg?.dimensions?.[0] || "");
  const [saving, setSaving] = useState(false);
  const [confirmedFinal,setConfirmedFinal]=useState(false);
  const [correcting,setCorrecting]=useState<StoryMetricValue|null>(null);
  const [queuedRun,setQueuedRun]=useState<string|null>(null);
  const updated=useRef(onStoryUpdated);updated.current=onStoryUpdated;
  const loadSequence=useRef(0);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Edit metric config
  const [editingDef, setEditingDef] = useState(false);
  const [editDef, setEditDef] = useState(cfg?.definition || "");
  const [editSources, setEditSources] = useState(cfg?.preferredSources || "");
  const [editDataSource, setEditDataSource] = useState(cfg?.dataSource || "grounded_search");
  const [editFrequency, setEditFrequency] = useState(cfg?.frequency || "monthly");
  const [editObservationPolicy,setEditObservationPolicy]=useState(cfg?.observationPolicy||(/\b(?:only finalized|finalized published|finalized (?:figures|data)|not preliminary)\b/i.test(cfg?.definition||'')?'final_only':'reported'));
  const [editDimensions, setEditDimensions] = useState((cfg?.dimensions || []).join(", "));
  const [savingDef, setSavingDef] = useState(false);
  const [editTitle, setEditTitle] = useState(cfg?.title || story.name);
  const [editUnit, setEditUnit] = useState(unit);
  const [syncing, setSyncing] = useState(false);

  const load = useCallback(async () => {
    const sequence=++loadSequence.current;
    setLoading(true);
    try {
      const data = await fetchMetricValues(story.id, datasetKey);
      if(sequence===loadSequence.current)setValues(data);
    } finally {
      if(sequence===loadSequence.current)setLoading(false);
    }
  }, [story.id, datasetKey]);

  useEffect(() => { void load();return()=>{loadSequence.current++;}; }, [load,cfg?.lastSync?.checkedAt]);
  useEffect(()=>{
    if(!queuedRun)return;
    let stopped=false,inFlight=false;
    const poll=async()=>{
      if(stopped||inFlight||document.hidden)return;inFlight=true;
      try {
        const response=await http.get<StoryRunsPage>('/api/stories/runs',{query:{story_id:story.id}});
        if(stopped)return;
        const run=response.runs.find((r) =>r.id===queuedRun);
        if(!run||['queued','running'].includes(run.status))return;
        await load();if(stopped)return;updated.current();
        toast({title:run.status==='error'?'Chart check incomplete':'Chart check complete',description:run.result?.reason,variant:run.status==='error'?'destructive':'default'});
        setQueuedRun(null);setSyncing(false);
      }catch{/* A failed status read is not a failed chart job. Activity remains authoritative. */}
      finally{inFlight=false;}
    };
    void poll();const timer=setInterval(()=>void poll(),5000);
    return()=>{stopped=true;clearInterval(timer);};
  },[queuedRun,story.id,load,toast]);

  const syncChart = async () => {
    setSyncing(true);
    let queued=false;
    const started = Date.now();
    try {
      try {
        const response = await http.post<EnrichmentResponse>("/api/stories/auto-enrich", { storyId: story.id, datasetKey,request_id:crypto.randomUUID() });
        const result = response?.results?.[0];
        if (result && ["error", "incomplete"].includes(result.status)) {
          toast({ title: "Chart check incomplete", description: result.reason, variant: "destructive" });
        } else if (result?.status === "queued") {
          if(!result.run_id)throw new Error('Chart queued; open Activity to check its status.');
          queued=true;setQueuedRun(result.run_id);
          toast({ title: "Chart check queued", description: "This chart will refresh when the check finishes. The report will not be regenerated." });
        } else if (result) {
          toast({ title: result.added || result.updated ? "Chart updated" : "Checked — no new observation", description: result.reason });
        }
      }
      catch (error: unknown) {
        // The edge can time out while the synchronous origin is still working.
        // Observe the persisted completion marker; never launch a duplicate.
        if (error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' && error.status && ![502,503,504,524].includes(error.status)) throw error;
        let completed = false;
        for (let attempt = 0; attempt < 60; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 5000));
          const current = (await fetchStories()).find(s => s.id === story.id);
          const dataset = datasetKey === "main" ? current?.metricConfig : current?.metricConfig?.datasets?.find(d => d.key === datasetKey);
          if (dataset?.lastSync && Date.parse(dataset.lastSync.checkedAt) >= started) { completed = true; break; }
        }
        if (!completed) throw new Error("Still processing or interrupted. Check the last result before retrying.");
      }
      await load(); onStoryUpdated();
    } catch (error: unknown) { toast({ title: "Chart sync not confirmed", description: errorMessage(error), variant: "destructive" }); }
    finally { if(!queued)setSyncing(false); }
  };

  const handleAdd = async () => {
    const num = parseFloat(addValue);
    if (isNaN(num)) { toast({ title: "Invalid value", variant: "destructive" }); return; }
    if (!addSource.trim()) { toast({ title: "Source is required", description: "Please enter the source of this data point.", variant: "destructive" }); return; }
    if (!addPeriodLabel.trim()) { toast({ title: "Period label is required", description: "Please specify what time period this value covers (e.g. Q4 2024).", variant: "destructive" }); return; }
    setSaving(true);
    try {
      // Combine period label into the source label: "BFS · Q4 2024"
      const combinedSource = !correcting&&addPeriodLabel.trim()
        ? `${addSource.trim()} · ${addPeriodLabel.trim()}`
        : addSource.trim();
      const configuredDimension = cfg?.dimensions?.includes(addDimension)
        ? addDimension
        : cfg?.dimensions?.[0];
      await addMetricValue(
        story.id, num,
        new Date(addDate + "T12:00:00Z").toISOString(),
        combinedSource, addSourceUrl || undefined,
        addNotes || undefined, false,
        configuredDimension, datasetKey,confirmedFinal?'final':'unknown',correcting?{replace_existing_id:correcting.id,expected_revision:correcting.revisionHistory?.length||0}:undefined,
      );
      setShowAdd(false);
      setCorrecting(null);setConfirmedFinal(false);
      setAddValue(""); setAddDate(new Date().toISOString().split("T")[0]);
      setAddSource(""); setAddSourceUrl(""); setAddPeriodLabel(""); setAddNotes("");
      toast({ title:correcting?'Observation corrected; previous revision retained':'Observation saved (duplicate retries are unchanged)' });
      load();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally { setSaving(false); }
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    try {
      await deleteMetricValue(story.id, id);
      load();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally { setDeletingId(null); }
  };

  const handleSaveDef = async () => {
    if (!cfg) return;
    setSavingDef(true);
    try {
      await http.put(`/api/stories/${story.id}/metric-datasets/${datasetKey}`, {
          ...cfg,
          title: editTitle,
          unit: editUnit,
          definition: editDef,
          preferredSources: editSources,
          dataSource: editDataSource,
          frequency: editFrequency,
          observationPolicy:editObservationPolicy,
          dimensions: parseMetricDimensions(editDimensions),
      });
      toast({ title: "Definition updated" });
      setEditingDef(false);
      onStoryUpdated();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally { setSavingDef(false); }
  };

  // Chart data: one scalar series for legacy metrics, or named series pivoted
  // by observation date for comparisons such as EU27 vs United States.
  const configuredDimensions = (cfg?.dimensions || []).filter(Boolean);
  const observedDimensions = [...new Set(values.map(v => v.dimension).filter((v): v is string => !!v))];
  const dimensions = configuredDimensions.length ? configuredDimensions : observedDimensions;
  const seriesNames = dimensions.length ? dimensions : ["Value"];
  const chartByDate = new Map<string, ChartRow>();
  for (const value of values) {
    const isoDate = value.recordedAt.slice(0, 10);
    const series = value.dimension || "Value";
    const row: ChartRow = chartByDate.get(isoDate) || {
      isoDate,
      timestamp: Date.parse(isoDate),
      date: format(parseISO(value.recordedAt), "d MMM yyyy"),
      sourceLabels: {},
    };
    row[series] = value.value;
    row.sourceLabels[series] = value.sourceLabel;
    chartByDate.set(isoDate, row);
  }
  const chartData = [...chartByDate.values()].sort((a, b) => a.isoDate.localeCompare(b.isoDate));

  const latest = values.length > 0 ? values[values.length - 1] : null;
  const previous = values.length > 1 ? values[values.length - 2] : null;
  const delta = latest && previous ? latest.value - previous.value : null;
  const deltaPercent = delta !== null && previous ? (delta / Math.abs(previous.value)) * 100 : null;
  const dimensionSummaries = dimensions.map(dimension => {
    const dimensionValues = values.filter(value => value.dimension === dimension);
    const current = dimensionValues[dimensionValues.length - 1] || null;
    const prior = dimensionValues[dimensionValues.length - 2] || null;
    return { dimension, current, prior, delta: current && prior ? current.value - prior.value : null };
  });

  if (loading && values.length === 0) {
    return <div className="flex items-center justify-center py-20"><RefreshCw className="w-5 h-5 animate-spin text-muted-foreground" /></div>;
  }

  return (
    <div className="w-full border border-border rounded-xl p-4 md:p-5 space-y-4 bg-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h2 className="text-lg font-semibold">{cfg?.title || story.name}</h2><p className="text-xs text-muted-foreground mt-1">{unit} · {cfg?.geography || "As defined below"}</p></div>
        {cfg?.dataSource !== "manual" && <Button variant="outline" size="sm" disabled={syncing} onClick={syncChart}><RefreshCw className={`w-3.5 h-3.5 mr-1 ${syncing ? "animate-spin" : ""}`} />{syncing ? "Checking…" : "Sync chart"}</Button>}
      </div>

      {/* ── Metric header ── */}
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex-1 min-w-0">
            {cfg?.geography && (
              <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider mb-1">{cfg.geography}</p>
            )}
            {dimensions.length > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-2">
                {dimensionSummaries.map(({ dimension, current, delta: dimensionDelta }, index) => (
                  <div key={dimension} className="rounded-lg border border-border bg-card px-3 py-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: DIMENSION_COLORS[index % DIMENSION_COLORS.length] }}>{dimension}</p>
                    <div className="flex items-baseline gap-2 mt-0.5">
                      <span className="text-xl font-bold">{current ? formatValue(current.value, unit, valueType) : "—"}</span>
                      {dimensionDelta !== null && (
                        <span className={`text-xs ${deltaColor(dimensionDelta, goal)}`}>
                          {dimensionDelta > 0 ? "+" : ""}{formatValue(dimensionDelta, unit, valueType)}
                        </span>
                      )}
                    </div>
                    {current?.sourceLabel && <p className="text-[10px] text-muted-foreground truncate mt-0.5">{current.sourceLabel}</p>}
                    {current&&<p className="text-[10px] text-muted-foreground">Observation: {format(parseISO(current.recordedAt),'d MMM yyyy')}</p>}
                  </div>
                ))}
              </div>
            ) : <div className="flex items-baseline gap-3 flex-wrap">
              {latest ? (
                <>
                  <span className="text-4xl font-bold text-foreground tracking-tight">
                    {formatValue(latest.value, unit, valueType)}
                  </span>
                  {delta !== null && (
                    <span className={`flex items-center gap-1 text-sm font-medium ${deltaColor(delta, goal)}`}>
                      {delta > 0 ? <TrendingUp className="w-4 h-4" /> : delta < 0 ? <TrendingDown className="w-4 h-4" /> : <Minus className="w-4 h-4" />}
                      {delta > 0 ? "+" : ""}{formatValue(delta, unit, valueType)}
                      {deltaPercent !== null && (
                        <span className="opacity-70">({deltaPercent > 0 ? "+" : ""}{deltaPercent.toFixed(1)}%)</span>
                      )}
                    </span>
                  )}
                </>
              ) : (
                <span className="text-2xl text-muted-foreground font-medium">No data yet</span>
              )}
            </div>}
            {dimensions.length === 0 && latest && (
              <p className="text-xs text-muted-foreground mt-1">
                {latest.sourceLabel ? (
                  <>
                    <span className="text-foreground/70">{latest.sourceLabel}</span>
                    {latest.sourceUrl && (
                      <a href={latest.sourceUrl} target="_blank" rel="noopener noreferrer" className="ml-1 inline-flex items-center gap-0.5 hover:text-primary transition-colors">
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </>
                ) : (
                  <>As of {format(parseISO(latest.recordedAt), "MMMM yyyy")}</>
                )}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            <Button size="sm" onClick={() => {setCorrecting(null);setShowAdd(!showAdd);}} className="gap-1.5 text-xs">
              <Plus className="w-3.5 h-3.5" />
              Add
            </Button>
          </div>
        </div>

        {/* ── Chart ── */}
        {values.length >= 1 ? (
          <div className="rounded-xl border border-border bg-card p-4 pt-5">
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={chartData} margin={{ top: 5, right: 5, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis dataKey="timestamp" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={v => format(new Date(v), "MMM yyyy")} tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} axisLine={false} tickLine={false} />
                <YAxis
                  tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                  axisLine={false} tickLine={false}
                  domain={["auto", "auto"]}
                  tickFormatter={v => `${Number(v).toLocaleString("en-US", { maximumFractionDigits: 3 })}${valueType === "percentage" ? "%" : ""}`}
                  width={45}
                />
                <Tooltip content={<CustomTooltip unit={unit} valueType={valueType} />} />
                {dimensions.length === 0 && previous && <ReferenceLine y={previous.value} stroke="hsl(var(--border))" strokeDasharray="4 4" />}
                {dimensions.length > 0 && <Legend wrapperStyle={{ fontSize: 11, cursor: "pointer" }} onClick={entry => { const key = String(entry.dataKey); setHiddenSeries(prev => prev.includes(key) ? prev.filter(s => s !== key) : [...prev, key]); }} />}
                {seriesNames.map((series, index) => {
                  const color = dimensions.length ? DIMENSION_COLORS[index % DIMENSION_COLORS.length] : seriesColor(goal);
                  return (
                    <Line key={series} type="linear" dataKey={series} name={series} hide={hiddenSeries.includes(series)} connectNulls stroke={color} strokeWidth={2} dot={{ fill: color, r: 4, strokeWidth: 0 }} activeDot={{ r: 5, strokeWidth: 0 }} />
                  );
                })}
              </LineChart>
            </ResponsiveContainer>
            <p className="text-[10px] text-muted-foreground mt-2">Dots are sourced observations; connecting lines are visual guides, not intermediate measurements. {dimensions.length > 1 && "Click a legend label to hide a series and rescale the axis."}</p>
          </div>
        ) : <p className="text-sm text-muted-foreground py-6">No eligible observations yet. Missing data is not zero.</p>}
        {observations.length>values.length&&<p role="status" className="text-xs text-destructive">{observations.length-values.length} preliminary or projected observation(s) excluded by this chart’s finalized-only policy. The original records remain in Data &amp; sources.</p>}
        {queuedRun&&<p role="status" className="text-xs text-muted-foreground">Checking this chart. You can leave this page; progress is recorded in Activity.</p>}
      </div>

      {/* ── Manual add form ── */}
      {showAdd && (
        <div className="rounded-xl border border-primary/30 bg-primary/5 p-4 space-y-3">
          <p className="text-xs font-semibold text-foreground">{correcting?'Correct observation (previous value and source will be retained)':'Add data point manually'}</p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[10px] text-muted-foreground mb-1 block">
                Value ({unit || "number"}) <span className="text-destructive">*</span>
              </label>
              <Input value={addValue} onChange={e => setAddValue(e.target.value)} placeholder="e.g. 18.3" type="number" step="any" />
            </div>
            <div>
              <label className="text-[10px] text-muted-foreground mb-1 block">Observation date</label>
              <Input value={addDate} onChange={e => setAddDate(e.target.value)} type="date" disabled={!!correcting}/>
            </div>
          </div>
          {dimensions.length > 0 && (
            <div>
              <label className="text-[10px] text-muted-foreground mb-1 block">Dimension <span className="text-destructive">*</span></label>
              <select value={addDimension} onChange={e => setAddDimension(e.target.value)} disabled={!!correcting} className="w-full text-sm bg-background border border-border rounded-lg px-3 py-2 text-foreground">
                {dimensions.map(dimension => <option key={dimension} value={dimension}>{dimension}</option>)}
              </select>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[10px] text-muted-foreground mb-1 block">
                Period this value covers <span className="text-destructive">*</span>
              </label>
              <Input value={addPeriodLabel} onChange={e => setAddPeriodLabel(e.target.value)} placeholder="e.g. Q4 2024 or 2024" />
            </div>
            <div>
              <label className="text-[10px] text-muted-foreground mb-1 block">
                Source name <span className="text-destructive">*</span>
              </label>
              <Input value={addSource} onChange={e => setAddSource(e.target.value)} placeholder="e.g. BFS, ASTRA…" />
            </div>
          </div>
          <div>
            <label className="text-[10px] text-muted-foreground mb-1 block">Source URL</label>
            <Input value={addSourceUrl} onChange={e => setAddSourceUrl(e.target.value)} placeholder="https://…" />
          </div>
          <div>
            <label className="text-[10px] text-muted-foreground mb-1 block">Notes (optional)</label>
            <Input value={addNotes} onChange={e => setAddNotes(e.target.value)} placeholder="Any caveats or methodology notes…" />
          </div>
          <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={confirmedFinal} onChange={e=>setConfirmedFinal(e.target.checked)}/>The source reports a finalized observation, not a preliminary figure or forecast.</label>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => setShowAdd(false)}>Cancel</Button>
            <Button size="sm" onClick={handleAdd} disabled={saving || !addValue.trim()} className="gap-1">
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              Save
            </Button>
          </div>
        </div>
      )}

      {/* ── Data table ── */}
      {observations.length > 0 && (
        <details className="space-y-2">
          <summary className="text-sm cursor-pointer">Data & sources ({observations.length} observations)</summary>
          <div className="divide-y divide-border rounded-xl border border-border overflow-hidden">
            {[...observations].reverse().map((v) => {
              const sameSeries = values.filter(candidate => candidate.dimension === v.dimension);
              const seriesIndex = sameSeries.findIndex(candidate => candidate.id === v.id);
              const prev = seriesIndex > 0 ? sameSeries[seriesIndex - 1] : null;
              const d = prev ? v.value - prev.value : null;
              return (
                <div key={v.id} className="flex items-center gap-3 px-4 py-3 bg-card hover:bg-secondary/30 transition-colors group">
                  <div className="flex-shrink-0 text-right min-w-[60px]">
                    <p className="text-xs text-muted-foreground">{format(parseISO(v.recordedAt), "d MMM yyyy")}</p>
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-baseline gap-2">
                      <span className="font-semibold text-foreground text-sm">{formatValue(v.value, unit, valueType)}</span>
                      {v.dimension && <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-secondary text-muted-foreground">{v.dimension}</span>}
                      {d !== null && (
                        <span className={`text-xs ${deltaColor(d, goal)}`}>
                          {d > 0 ? "+" : ""}{formatValue(d, unit, valueType)}
                        </span>
                      )}
                      {v.isAiSourced && <Bot className="w-3 h-3 text-primary/60 flex-shrink-0" />}
                    </div>
                    {v.observationWarning&&<p className="text-xs text-destructive">{v.observationWarning}</p>}
                    {!!v.revisionHistory?.length&&<details className="text-xs text-muted-foreground"><summary className="cursor-pointer">{v.revisionHistory.length} previous revision(s)</summary>{v.revisionHistory.map((revision,index)=><p key={index}>{formatValue(Number(revision.value),unit,valueType)} · {revision.source_label} · corrected {new Date(revision.corrected_at).toLocaleString(undefined, { timeZone })}</p>)}</details>}
                    {v.sourceLabel && (
                      <p className="text-[11px] text-muted-foreground truncate flex items-center gap-1">
                        {v.sourceLabel}
                        {v.sourceUrl && (
                          <a href={v.sourceUrl} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="hover:text-primary transition-colors">
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </p>
                    )}
                    {v.notes && <p className="text-xs text-muted-foreground mt-1">{v.notes}</p>}
                  </div>
                  <Button variant="ghost" size="sm" aria-label="Correct observation" onClick={()=>{setCorrecting(v);setAddValue(String(v.value));setAddDate(v.recordedAt.slice(0,10));setAddDimension(v.dimension||'');setAddSource(v.sourceLabel||'');setAddSourceUrl(v.sourceUrl||'');setAddPeriodLabel(v.recordedAt.slice(0,10));setAddNotes(v.notes||'');setConfirmedFinal(false);setShowAdd(true);}}><Pencil className="w-3.5 h-3.5"/></Button>
                  <Button
                    variant="ghost" size="sm"
                    onClick={() => handleDelete(v.id)}
                    disabled={deletingId === v.id}
                    className="h-7 w-7 p-0 opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0"
                  >
                    {deletingId === v.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5 text-destructive" />}
                  </Button>
                </div>
              );
            })}
          </div>
        </details>
      )}


      {/* ── Metric definition ── */}
      {cfg && (
        <details className="border-t border-border pt-3 space-y-2">
          <summary className="text-sm cursor-pointer">Definition & settings</summary>
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Metric definition</p>
            <Button variant="ghost" size="sm" onClick={() => { setEditingDef(!editingDef); setEditDef(cfg.definition); setEditSources(cfg.preferredSources); setEditDimensions((cfg.dimensions || []).join(", ")); setEditDataSource(cfg.dataSource || "grounded_search"); setEditFrequency(cfg.frequency); }} className="h-7 w-7 p-0">
              <Pencil className="w-3.5 h-3.5 text-muted-foreground" />
            </Button>
          </div>
          {editingDef ? (
            <div className="space-y-2">
              <label className="text-xs block">Chart title<Input value={editTitle} onChange={e => setEditTitle(e.target.value)} /></label>
              <label className="text-xs block">Unit<Input value={editUnit} onChange={e => setEditUnit(e.target.value)} /></label>
              <label className="text-xs block">Data source
                <select value={editDataSource} onChange={e => setEditDataSource(e.target.value as typeof editDataSource)} className="block w-full bg-background border border-border rounded-lg px-3 py-2 mt-1">
                  <option value="grounded_search">AI grounded search</option>
                  <option value="manual">Manual / verified imports only</option>
                  <option value="epoch_ai_it_power">Epoch AI — tracked facilities’ IT power (CSV)</option>
                </select>
              </label>
              {editDataSource === "epoch_ai_it_power" && <p className="text-xs text-muted-foreground">Downloads dated IT-power records directly and sums listed operational capacity in GW, excluding future records. Coverage is incomplete and uneven by country: these are not national totals, and zero means no capacity captured in the dataset. Supports EU27, Switzerland, United States, China, United Kingdom, and Rest of World. No AI tokens. The definition below describes the metric; it does not change this calculation.</p>}
              <label className="text-xs block">Observation frequency
                <select value={editFrequency} onChange={e => setEditFrequency(e.target.value as typeof editFrequency)} className="block w-full bg-background border border-border rounded-lg px-3 py-2 mt-1">
                  <option value="as_available">As available</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="annually">Annually</option>
                </select>
              </label>
              <p className="text-[10px] text-muted-foreground">Publication frequency describes the source; automatic checks follow the story schedule. Manual Sync checks only this chart, without regenerating the report.</p>
              <label className="text-xs block">Observation policy<select aria-label="Observation policy" value={editObservationPolicy} onChange={e=>setEditObservationPolicy(e.target.value as 'reported'|'final_only')} className="block w-full bg-background border border-border rounded-lg px-3 py-2 mt-1"><option value="final_only">Finalized observations only</option><option value="reported">Reported observations</option></select></label>
              <textarea
                value={editDef}
                onChange={e => setEditDef(e.target.value)}
                rows={4}
                className="w-full text-xs bg-background border border-border rounded-lg px-3 py-2 resize-none focus:outline-none focus:ring-1 focus:ring-ring text-foreground"
              />
              <div>
                <label className="text-[10px] text-muted-foreground mb-1 block">Preferred sources</label>
                <input
                  value={editSources}
                  onChange={e => setEditSources(e.target.value)}
                  className="w-full text-xs bg-background border border-border rounded-lg px-3 py-1.5 focus:outline-none focus:ring-1 focus:ring-ring text-foreground"
                />
              </div>
              <div>
                <label className="text-[10px] text-muted-foreground mb-1 block">Comparison dimensions (comma-separated)</label>
                <input
                  value={editDimensions}
                  onChange={e => setEditDimensions(e.target.value)}
                  placeholder="e.g. EU27, United States"
                  className="w-full text-xs bg-background border border-border rounded-lg px-3 py-1.5 focus:outline-none focus:ring-1 focus:ring-ring text-foreground"
                />
                <p className="text-[10px] text-muted-foreground mt-1">{editDataSource === "epoch_ai_it_power" ? "All locations share one dataset download; use the supported location names above." : editDataSource === "manual" ? "Up to eight dimensions. Manual charts do not make AI calls." : "Up to eight comparable series share one grounded lookup and one extraction per chart. Missing evidence remains a gap."}</p>
              </div>
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setEditingDef(false)}><X className="w-3.5 h-3.5 mr-1" />Cancel</Button>
                <Button size="sm" onClick={handleSaveDef} disabled={savingDef}>
                  {savingDef ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" /> : <Check className="w-3.5 h-3.5 mr-1" />}
                  Save
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-2 text-xs text-muted-foreground">
              <p className="leading-relaxed">{cfg.definition || <em>No definition set</em>}</p>
              <p>{cfg.dataSource === "epoch_ai_it_power" ? "Source: Epoch AI dated CSV · tracked facilities only · no AI tokens" : cfg.dataSource === "manual" ? "Verified imports / manual observations · no automatic AI calls" : "Updates: grounded web search · individual sources linked with each observation"}</p>
              {cfg.dataSource === "epoch_ai_it_power" && <p className="text-foreground">Not national totals. Coverage varies by country; zero means no listed capacity, not no real-world capacity. Changes can reflect newly discovered sites or source revisions, not just new openings.</p>}
              <div className="flex flex-wrap gap-2 pt-1">
                <span className="px-2 py-0.5 rounded-full bg-secondary border border-border text-foreground/70">{cfg.unit}</span>
                {cfg.geography && <span className="px-2 py-0.5 rounded-full bg-secondary border border-border text-foreground/70">{cfg.geography}</span>}
                {(cfg.dimensions || []).map(dimension => <span key={dimension} className="px-2 py-0.5 rounded-full bg-secondary border border-border text-foreground/70">{dimension}</span>)}
                <span className="px-2 py-0.5 rounded-full bg-secondary border border-border text-foreground/70">{cfg.frequency}</span>
                {cfg.preferredSources && <span className="px-2 py-0.5 rounded-full bg-secondary border border-border text-foreground/70">Sources: {cfg.preferredSources}</span>}
              </div>
            </div>
          )}
        </details>
      )}

      {/* ── Auto-enrich note ── */}
      {cfg?.lastSync && <p className={`text-xs ${["error", "incomplete"].includes(cfg.lastSync.status) ? "text-destructive" : "text-muted-foreground"}`}>Last sync: {cfg.lastSync.status} · {cfg.lastSync.reason} ({metricCheckTime(cfg.lastSync.checkedAt, timeZone)})</p>}
      {cfg?.dataSource !== "manual" && cfg?.automaticSync?.nextRetryAt && <p className="text-xs text-muted-foreground">Automatic retry: {metricCheckTime(cfg.automaticSync.nextRetryAt, timeZone)} or the next scheduler tick after that. Other completed charts will not be searched again this interval. Manual sync is available now.</p>}
      {story.storyType!=='data'&&cfg?.lastSync?.status==='incomplete'&&!cfg?.automaticSync?.nextRetryAt&&<p className="text-xs text-muted-foreground">Missing series will be checked at the next story run. Use Sync chart for an earlier check without regenerating the report.</p>}
      {datasetKey === "main" && !cfg?.lastSync && story.lastEnrichedAt && (
        <p className="text-[11px] text-muted-foreground flex items-center gap-1.5 px-1">
          <Zap className="w-3 h-3 text-primary" />
          Last checked for new data: {metricCheckTime(story.lastEnrichedAt, timeZone)}
        </p>
      )}
    </div>
  );
}
