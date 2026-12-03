import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
export const recapSourceTypes = [
  ["rss", "Feeds"], ["newsletter", "Newsletters"], ["youtube", "YouTube"], ["podcast", "Podcasts"],
  ["x", "X"], ["agent_news", "Agent News"], ["publication", "Publications"], ["crawler", "Crawlers"],
  ["polymarket", "Prediction trackers"], ["story", "Story updates"], ["bookmarks", "Bookmarks"], ["notes", "Notes"],
] as const;
export type CustomRecapRequest = { customPrompt: string; lookbackHours?: number; sourceTypes?: string[] };
export default function CustomRecapDialog({ open, onOpenChange, generating, onGenerate }: {
  open: boolean; onOpenChange: (open: boolean) => void; generating: boolean;
  onGenerate: (request: CustomRecapRequest) => Promise<boolean>;
}) {
  const [prompt, setPrompt] = useState("");
  const [hours, setHours] = useState("");
  const [chooseTypes, setChooseTypes] = useState(false);
  const [types, setTypes] = useState<string[]>(recapSourceTypes.map(([id]) => id));
  const submit = async () => {
    if (generating || chooseTypes && !types.length) return;
    const success = await onGenerate({ customPrompt: prompt.trim() || "Summarize the most important developments from the selected sources and period.",
      ...(hours ? { lookbackHours: Number(hours) } : {}), ...(chooseTypes ? { sourceTypes: types } : {}) });
    if (success) { onOpenChange(false); setPrompt(""); setHours(""); setChooseTypes(false); setTypes(recapSourceTypes.map(([id]) => id)); }
  };
  return <Dialog open={open} onOpenChange={next => { if (!generating) onOpenChange(next); }}><DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
    <DialogHeader><DialogTitle>Custom recap</DialogTitle><DialogDescription>Generate a one-off briefing from your GoodBrief library. Saved schedules and preferences stay unchanged.</DialogDescription></DialogHeader>
    <label className="block space-y-2 text-sm"><span className="font-medium">Focus <span className="font-normal text-muted-foreground">(optional)</span></span><textarea value={prompt} onChange={e => setPrompt(e.target.value)} disabled={generating} rows={3} maxLength={8000} placeholder="What would you like to catch up on?" className="w-full rounded-md border border-input bg-background p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"/></label>
    <label className="block space-y-2 text-sm"><span className="font-medium">Lookback window <span className="font-normal text-muted-foreground">(optional)</span></span><select value={hours} onChange={e => setHours(e.target.value)} disabled={generating} className="w-full rounded-md border border-input bg-background p-2"><option value="">Default: last 7 days</option>{[[1,"Last hour"],[6,"Last 6 hours"],[12,"Last 12 hours"],[24,"Last 24 hours"],[48,"Last 2 days"],[72,"Last 3 days"],[168,"Last 7 days"],[336,"Last 14 days"],[720,"Last 30 days"]].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select><span className="block text-xs text-muted-foreground">Uses content received or made recap-ready during this period.</span></label>
    <fieldset disabled={generating} className="space-y-3"><legend className="sr-only">Source types</legend><label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={chooseTypes} onChange={e => setChooseTypes(e.target.checked)} className="accent-primary"/>Choose source types <span className="font-normal text-muted-foreground">(optional)</span></label>{chooseTypes ? <><div className="grid grid-cols-2 gap-2">{recapSourceTypes.map(([id,label])=><label key={id} className="flex items-center gap-2 py-1 text-sm"><input type="checkbox" checked={types.includes(id)} onChange={e => setTypes(old => e.target.checked ? [...old,id] : old.filter(t => t!==id))} className="accent-primary"/>{label}</label>)}</div><p className="text-xs text-muted-foreground">Overrides type defaults for this recap only. Individual source exclusions and completed-summary requirements still apply.</p>{!types.length&&<p role="alert" className="text-xs text-destructive">Choose at least one source type.</p>}</> : <p className="text-xs text-muted-foreground">Uses your saved recap source defaults.</p>}</fieldset>
    <div className="flex justify-end gap-2 border-t border-border pt-4"><Button variant="ghost" disabled={generating} onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={generating || chooseTypes && !types.length} onClick={() => void submit()}>{generating ? "Generating…" : "Generate custom recap"}</Button></div>
  </DialogContent></Dialog>;
}
