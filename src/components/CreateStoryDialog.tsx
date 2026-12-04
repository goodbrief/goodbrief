import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { errorMessage } from "@/lib/errorMessage";
import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, Plus, Zap, MessageSquare, ChevronRight, BarChart2, ChevronLeft } from "lucide-react";
import { createStory } from "@/lib/storiesApi";
import { metricEnrichSchedule, metricEnrichScheduleLabel } from "@/lib/metricSchedule";
import { parseMetricDimensions } from "@/lib/metricDimensions";
import { useToast } from "@/hooks/use-toast";
import type { Story, MetricConfig } from "@/types/stories";
import StorySetupChat from './stories/StorySetupChat';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (story: Story) => void;
}

type Mode = "follow" | "chat" | "data_step1" | "data_step2";

const VALUE_TYPES = [
  { value: "absolute", label: "Absolute", example: "e.g. 52,000 USD" },
  { value: "percentage", label: "Percentage", example: "e.g. 18.3 %" },
  { value: "index", label: "Index", example: "e.g. 124.5 pts" },
  { value: "ratio", label: "Ratio", example: "e.g. 3.2 ×" },
] as const;

const FREQUENCY_OPTIONS = [
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "annually", label: "Annually" },
  { value: "weekly", label: "Weekly" },
  { value: "as_available", label: "As available" },
] as const;

const DIRECTION_OPTIONS = [
  { value: "up", label: "↑ Higher is better" },
  { value: "down", label: "↓ Lower is better" },
  { value: "neutral", label: "· No preference" },
] as const;

export default function CreateStoryDialog({ open, onOpenChange, onCreated }: Props) {
  const { zone } = useReaderTimeZone();
  const { toast } = useToast();
  const [mode, setMode] = useState<Mode>("follow");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);

  // Metric-specific state
  const [metricUnit, setMetricUnit] = useState("");
  const [metricDefinition, setMetricDefinition] = useState("");
  const [metricGeo, setMetricGeo] = useState("");
  const [metricDimensions, setMetricDimensions] = useState("");
  const [metricSources, setMetricSources] = useState("");
  const [metricFrequency, setMetricFrequency] = useState<MetricConfig["frequency"]>("quarterly");
  const [metricValueType, setMetricValueType] = useState<MetricConfig["valueType"]>("absolute");
  const [metricDirection, setMetricDirection] = useState<MetricConfig["directionGoal"]>("neutral");

  const reset = () => {
    setMode("follow");
    setName(""); setDescription("");
    setMetricUnit(""); setMetricDefinition(""); setMetricGeo(""); setMetricDimensions("");
    setMetricSources(""); setMetricFrequency("quarterly");
    setMetricValueType("absolute"); setMetricDirection("neutral");
  };

  const handleOpenChange = (val: boolean) => {
    if (!val) reset();
    onOpenChange(val);
  };

  const handleCreate = async () => {
    if (!name.trim()) return;
    setSaving(true);
    try {
      if (mode === "chat") {
        const story = await createStory(name.trim(), description.trim(), "💬", undefined, "chat");
        toast({ title: "Story created", description: `"${story.name}" is ready for conversation` });
        reset(); onOpenChange(false); onCreated(story);
      } else if (mode === "data_step2") {
        const cfg: MetricConfig = {
          unit: metricUnit.trim(),
          definition: metricDefinition.trim(),
          geography: metricGeo.trim(),
          preferredSources: metricSources.trim(),
          frequency: metricFrequency,
          valueType: metricValueType,
          directionGoal: metricDirection,
          dimensions: parseMetricDimensions(metricDimensions),
        };
        const schedule = JSON.stringify(metricEnrichSchedule(metricFrequency));
        const story = await createStory(name.trim(), description.trim(), "📈", schedule, "data", cfg,{sources:'web',publish_updates:false});
        toast({ title: "Story created", description: `"${story.name}" will check ${metricEnrichScheduleLabel(metricFrequency, zone)}` });
        reset(); onOpenChange(false); onCreated(story);
      }
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const step1Valid = name.trim().length > 0 && metricUnit.trim().length > 0 && metricDefinition.trim().length > 0;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-2xl max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New story</DialogTitle>
        </DialogHeader>

        <p className="text-sm text-muted-foreground">Create a monitoring brief together, or write it yourself. You review the exact prompt and settings before anything is scheduled.</p>
        <label className="block text-sm font-medium">Starting setup
          <select aria-label="Starting setup" value={mode.startsWith('data_')?'data_step1':mode} disabled={saving} onChange={e=>setMode(e.target.value as Mode)} className="mt-2 w-full border border-border rounded-md bg-background p-2">
            <option value="follow">Research watch</option>
            <option value="chat">Discussion — no schedule</option>
            <option value="data_step1">Metric chart</option>
          </select>
        </label>

        {/* ── Follow Story form ── */}
        {mode === "follow" && (
          <StorySetupChat onCancel={()=>handleOpenChange(false)} onCreated={story=>{reset();onOpenChange(false);onCreated(story);}}/>
        )}

        {/* ── AI Chat form ── */}
        {mode === "chat" && (
          <div className="space-y-4 pt-2">
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Name</label>
              <Input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Ask about climate policy, Startup ideas…" onKeyDown={e => e.key === "Enter" && handleCreate()} autoFocus />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Context / focus <span className="font-normal opacity-70">(optional)</span></label>
              <Textarea value={description} onChange={e => setDescription(e.target.value)} placeholder="Describe the topic or give context for the AI to keep in mind…" rows={3} />
            </div>
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground px-1 rounded-lg border border-border bg-secondary/30 p-2.5">
              <MessageSquare className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
              <span>Starts without automatic monitoring. You can link articles, add a schedule and configure research in the same story workspace.</span>
            </div>
            <div className="flex gap-2">
              <Button variant="ghost" size="sm" onClick={() => handleOpenChange(false)}>Cancel</Button>
              <Button onClick={handleCreate} disabled={saving || !name.trim()} className="flex-1 gap-2">
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <MessageSquare className="w-4 h-4" />}
                {saving ? "Creating…" : "Create story"}
              </Button>
            </div>
          </div>
        )}

        {/* ── Metric Step 1: Define the metric ── */}
        {mode === "data_step1" && (
          <div className="space-y-4 pt-2">
            <div className="text-xs text-muted-foreground bg-secondary/40 rounded-lg p-3 leading-relaxed">
              Be precise — the AI uses this definition to find the <strong className="text-foreground">exact same value</strong> every time, not a similar one.
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Metric name</label>
              <Input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. EV share of new car registrations in Switzerland" autoFocus />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Unit</label>
                <Input value={metricUnit} onChange={e => setMetricUnit(e.target.value)} placeholder="e.g. % , USD, index pts" />
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Geography / scope</label>
                <Input value={metricGeo} onChange={e => setMetricGeo(e.target.value)} placeholder="e.g. Switzerland, EU27" />
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Exact definition</label>
              <Textarea
                value={metricDefinition}
                onChange={e => setMetricDefinition(e.target.value)}
                placeholder="Describe precisely what is measured, the population/base, any exclusions, and the official definition if applicable. The AI will use this to avoid picking up wrong variants."
                rows={4}
              />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Comparison dimensions <span className="font-normal opacity-70">(optional)</span></label>
              <Input
                value={metricDimensions}
                onChange={e => setMetricDimensions(e.target.value)}
                placeholder="e.g. EU27, United States"
              />
              <p className="text-[10px] text-muted-foreground mt-1">Up to eight comma-separated series. Each dimension runs its own grounded search, so two dimensions use roughly twice the search tokens.</p>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-2 block">Value type</label>
              <div className="grid grid-cols-2 gap-2">
                {VALUE_TYPES.map(vt => (
                  <button
                    key={vt.value}
                    onClick={() => setMetricValueType(vt.value)}
                    className={`text-left px-3 py-2 rounded-lg border text-xs transition-colors ${metricValueType === vt.value ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:border-primary/40"}`}
                  >
                    <div className="font-medium">{vt.label}</div>
                    <div className="opacity-70">{vt.example}</div>
                  </button>
                ))}
              </div>
            </div>
            <div className="flex gap-2">
              <Button variant="ghost" size="sm" onClick={() => handleOpenChange(false)}>Cancel</Button>
              <Button onClick={() => setMode("data_step2")} disabled={!step1Valid} className="flex-1 gap-2">
                Next <ChevronRight className="w-4 h-4" />
              </Button>
            </div>
          </div>
        )}

        {/* ── Metric Step 2: Sources & schedule ── */}
        {mode === "data_step2" && (
          <div className="space-y-4 pt-2">
            <div className="rounded-lg border border-border bg-secondary/30 px-3 py-2 text-xs">
              <span className="font-medium text-foreground">{name}</span>
              <span className="text-muted-foreground ml-1">· {metricUnit} · {metricGeo || "Global"}</span>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Preferred sources <span className="font-normal opacity-70">(optional)</span></label>
              <Input
                value={metricSources}
                onChange={e => setMetricSources(e.target.value)}
                placeholder="e.g. BFS, ASTRA, IEA, World Bank, OECD…"
              />
              <p className="text-[10px] text-muted-foreground mt-1">The AI will prioritise these sources to ensure consistent methodology across data points</p>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-2 block">Update frequency</label>
              <div className="flex flex-wrap gap-2">
                {FREQUENCY_OPTIONS.map(f => (
                  <button
                    key={f.value}
                    onClick={() => setMetricFrequency(f.value)}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${metricFrequency === f.value ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:border-primary/40"}`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-2 block">Direction goal</label>
              <div className="flex gap-2">
                {DIRECTION_OPTIONS.map(d => (
                  <button
                    key={d.value}
                    onClick={() => setMetricDirection(d.value)}
                    className={`flex-1 px-2 py-2 rounded-lg border text-xs font-medium transition-colors ${metricDirection === d.value ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:border-primary/40"}`}
                  >
                    {d.label}
                  </button>
                ))}
              </div>
              <p className="text-[10px] text-muted-foreground mt-1">Used to colour-code changes in the chart</p>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground px-1">
              <Zap className="w-3.5 h-3.5 text-primary flex-shrink-0" />
              <span>Grounded search will check for a new data point <strong className="text-foreground">{metricEnrichScheduleLabel(metricFrequency, zone)}</strong></span>
            </div>
            <div className="flex gap-2">
              <Button variant="ghost" size="sm" onClick={() => setMode("data_step1")}><ChevronLeft className="w-4 h-4 mr-1" />Back</Button>
              <Button onClick={handleCreate} disabled={saving} className="flex-1 gap-2">
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <BarChart2 className="w-4 h-4" />}
                {saving ? "Creating…" : "Create story"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
