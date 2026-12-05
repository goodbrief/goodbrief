import { usageKeyLabel } from "./usageKeyLabel";
import { useState, useEffect } from "react";
import { http } from "@/lib/http";
import PreferenceForm, { type EditorData } from "./PreferenceForm";

function formatAudioMinutes(seconds: unknown): string {
  const minutes = Number(seconds || 0) / 60;
  if (!minutes) return "";
  return `${minutes < 10 ? minutes.toFixed(1) : Math.round(minutes)} audio min`;
}

interface UsageTotals<T = number> { tokens: T; calls: number; audio_seconds: number }
interface UsageReport {
  today: UsageTotals;
  month: UsageTotals;
  by_feature: (UsageTotals<number | string> & { feature: string })[];
  by_key: (UsageTotals<number | string> & { key_id: string; provider: string; key_source: string })[];
}

export default function Budgets({ prefs }: EditorData) {
  const [usage, setUsage] = useState<UsageReport | null>(null);
  const keyUsageRows = usage?.by_key || [];
  const maxKeyTokens = Math.max(...keyUsageRows.map((key) => Number(key.tokens)), 1);
  const [error, setError] = useState(false);
  useEffect(() => { http.get<UsageReport>("/api/auth/llm-usage").then(setUsage).catch(() => setError(true)); }, []);
  const [capsDraft, setCapsDraft] = useState<Record<string, string>>(() => Object.fromEntries(
    Object.entries(prefs.llm_caps ?? {}).filter(([k]) => k.startsWith("own_")).map(([k, v]) => [k, String(v)])));
  if (error) return <p role="alert" className="p-4">Could not load usage.</p>;
  if (!usage) return <p role="status" className="p-4">Loading usage…</p>;
  return <PreferenceForm draft={{ llm_caps: Object.fromEntries(Object.entries(capsDraft).map(([k, v]) => [k, Number(v) > 0 ? Number(v) : 0])) }}>
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3">
        <div className="bg-secondary/50 rounded-xl p-3.5">
          <p className="text-xs text-muted-foreground">Today</p>
          <p className="text-lg font-semibold">{(usage.today.tokens / 1000).toFixed(1)}k tokens</p>
          <p className="text-xs text-muted-foreground">{usage.today.calls} requests{usage.today.audio_seconds > 0 ? ` · ${formatAudioMinutes(usage.today.audio_seconds)}` : ""}</p>
        </div>
        <div className="bg-secondary/50 rounded-xl p-3.5">
          <p className="text-xs text-muted-foreground">Last 30 days</p>
          <p className="text-lg font-semibold">{(usage.month.tokens / 1e6).toFixed(2)}M tokens</p>
          <p className="text-xs text-muted-foreground">{usage.month.calls} requests{usage.month.audio_seconds > 0 ? ` · ${formatAudioMinutes(usage.month.audio_seconds)}` : ""}</p>
        </div>
      </div>
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">By feature (30d)</p>
        {usage.by_feature.map((f) => {
          const max = Math.max(...usage.by_feature.map((x) => Number(x.tokens)), 1);
          return (
            <div key={f.feature} className="mb-1.5">
              <div className="flex justify-between text-xs mb-0.5">
                <span>{f.feature}</span>
                <span className="text-muted-foreground">{(Number(f.tokens) / 1000).toFixed(0)}k · {f.calls}×{Number(f.audio_seconds) > 0 ? ` · ${formatAudioMinutes(f.audio_seconds)}` : ""}</span>
              </div>
              <div className="h-1.5 bg-secondary rounded-full overflow-hidden">
                <div className="h-full bg-primary/60" style={{ width: `${100 * Number(f.tokens) / max}%` }} />
              </div>
            </div>
          );
        })}
        {usage.by_feature.length === 0 && <p className="text-xs text-muted-foreground">No AI usage yet.</p>}
      </div>
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">Key usage (30d)</p>
        <div>
          {keyUsageRows.map((k) => (
            <div key={`${k.key_id}:${k.provider}:${k.key_source}`} className="mb-1.5">
              <div className="flex justify-between gap-3 text-xs mb-0.5">
                <span className="font-medium text-foreground">{usageKeyLabel(k.key_id, k.provider)}</span>
                <span className="text-muted-foreground text-right">{(Number(k.tokens) / 1000).toFixed(1)}k tokens · {k.calls} requests{Number(k.audio_seconds) > 0 ? ` · ${formatAudioMinutes(k.audio_seconds)}` : ""}</span>
              </div>
              <div className="h-1.5 bg-secondary rounded-full overflow-hidden">
                <div className="h-full bg-sky-500/70" style={{ width: `${100 * Number(k.tokens) / maxKeyTokens}%` }} />
              </div>
            </div>
          ))}
          {keyUsageRows.length === 0 && <p className="text-xs text-muted-foreground">No key usage yet.</p>}
        </div>
        <p className="text-[11px] text-muted-foreground mt-2">Keys are identified only by provider and purpose. GoodBrief never stores a key value or fingerprint in usage records.</p>
        {(usage?.by_feature || []).some((f) => String(f.feature).endsWith('-usage-unconfirmed')) && <p role="status" className="text-xs text-muted-foreground mt-2">Some attempted calls have unconfirmed provider usage. Their missing tokens are not zero cost; check provider billing for the complete charge.</p>}
      </div>
      <p className="text-xs text-muted-foreground">
        Google's free-tier limits are dynamic per project —{" "}
        <a href="https://aistudio.google.com/rate-limit" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">view live limits in AI Studio</a>.
      </p>
      <div className="border-t border-border pt-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">Daily caps for your keys</p>
        <div className="grid grid-cols-2 gap-3">
          {[["own_gemini_daily_tokens", "Gemini: tokens/day"], ["own_gemini_daily_calls", "Gemini: requests/day"], ["own_openrouter_daily_tokens", "OpenRouter: tokens/day"], ["own_openrouter_daily_calls", "OpenRouter: requests/day"], ["own_xai_daily_calls", "xAI speech: requests/day"]].map(([k, label]) => (
            <div key={k}>
              <label className="text-xs text-muted-foreground block mb-1">{label}</label>
              <input type="number" min="0" placeholder="off"
                value={capsDraft[k] || ""}
                onChange={(e) => setCapsDraft((prev) => ({ ...prev, [k]: e.target.value }))}
                className="w-full text-sm bg-secondary rounded-lg px-3 py-2 outline-none ring-1 ring-transparent focus:ring-primary" />
            </div>
          ))}
        </div>
        <p className="text-xs text-muted-foreground mt-2">A self-set budget for your own keys, protecting against runaway usage. The search-grounding key counts into the Gemini bucket. 0 or empty removes a cap. Reservations are enforced before each metered call; capped calls fail with a clear message and scheduled recaps skip gracefully.</p>
      </div>
    </div>
  </PreferenceForm>;
}
