import { useState, useEffect, useCallback } from "react";
import { http } from "@/lib/http";
import { RefreshCw } from "lucide-react";
import {
  AreaChart, Area, BarChart, Bar, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend,
} from "recharts";

interface LlmUsage {
  days: number;
  daily: { day: string; global_tokens: number; custom_tokens: number }[];
  byFeature: { feature: string; total_tokens: number; global_tokens: number; calls: number }[];
  byUser: { user_id: string; display_name: string; total_tokens: number; global_tokens: number }[];
  caps: { daily_cap: number; user_monthly_cap: number; global_tokens_today: number };
}

const fmt = (n: number): string =>
  n >= 1e9 ? (n / 1e9).toFixed(1) + "B" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n);

const GLOBAL_COLOR = "#ef4444"; // owner's bill
const CUSTOM_COLOR = "#3b82f6"; // user's own key

function ChartCard({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border p-4">
      <div className="flex items-baseline justify-between mb-3">
        <h3 className="text-xs font-semibold text-foreground">{title}</h3>
        {hint && <span className="text-[10px] text-muted-foreground">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

export default function LlmUsagePanel() {
  const [data, setData] = useState<LlmUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [days, setDays] = useState(30);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await http.get<LlmUsage>(`/api/admin/llm-usage?days=${days}`));
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => { load(); }, [load]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-48">
        <RefreshCw className="w-6 h-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!data) return <div className="text-sm text-muted-foreground">Failed to load LLM usage.</div>;

  const totalGlobal = data.daily.reduce((s, d) => s + d.global_tokens, 0);
  const totalCustom = data.daily.reduce((s, d) => s + d.custom_tokens, 0);
  const capPct = data.caps.daily_cap ? Math.min(100, Math.round((100 * data.caps.global_tokens_today) / data.caps.daily_cap)) : 0;

  return (
    <div className="space-y-5">
      {/* Controls + headline totals */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <select
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="text-xs bg-secondary rounded-lg px-2 py-1.5 outline-none text-foreground cursor-pointer"
          >
            <option value={7}>Last 7d</option>
            <option value={14}>Last 14d</option>
            <option value={30}>Last 30d</option>
            <option value={90}>Last 90d</option>
          </select>
          <button onClick={load} className="p-1.5 rounded-lg hover:bg-secondary transition-colors" title="Refresh">
            <RefreshCw className="w-4 h-4 text-muted-foreground" />
          </button>
        </div>
        <div className="flex items-center gap-4 text-xs">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span className="w-2.5 h-2.5 rounded-sm" style={{ background: GLOBAL_COLOR }} /> Global (owner): <span className="font-semibold text-foreground">{fmt(totalGlobal)}</span>
          </span>
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span className="w-2.5 h-2.5 rounded-sm" style={{ background: CUSTOM_COLOR }} /> Custom (users): <span className="font-semibold text-foreground">{fmt(totalCustom)}</span>
          </span>
        </div>
      </div>

      {/* Cap status */}
      <div className="rounded-xl border border-border p-4">
        <div className="flex items-center justify-between text-xs mb-2">
          <span className="font-medium">Daily global-key cap</span>
          <span className="text-muted-foreground">
            {data.caps.daily_cap ? `${fmt(data.caps.global_tokens_today)} / ${fmt(data.caps.daily_cap)} today (${capPct}%)` : "no cap set"}
          </span>
        </div>
        {data.caps.daily_cap ? (
          <div className="h-2 rounded-full bg-secondary overflow-hidden">
            <div
              className={`h-full transition-all ${capPct >= 90 ? "bg-destructive" : capPct >= 70 ? "bg-yellow-500" : "bg-primary"}`}
              style={{ width: `${capPct}%` }}
            />
          </div>
        ) : (
          <p className="text-[11px] text-muted-foreground">
            Set <code>LLM_DAILY_TOKEN_CAP</code> to enable. Custom-key usage is recorded but never capped.
          </p>
        )}
      </div>

      {/* Tokens per day: global vs custom */}
      <ChartCard title="Tokens per day" hint="global (owner's bill) vs custom (user keys)">
        <ResponsiveContainer width="100%" height={220}>
          <AreaChart data={data.daily} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
            <XAxis dataKey="day" tick={{ fontSize: 10 }} tickFormatter={(d: string) => d.slice(5)} />
            <YAxis tick={{ fontSize: 10 }} tickFormatter={fmt} width={42} />
            <Tooltip formatter={(v) => fmt(Number(v))} />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Area type="monotone" dataKey="global_tokens" name="Global" stackId="1" stroke={GLOBAL_COLOR} fill={GLOBAL_COLOR} fillOpacity={0.3} />
            <Area type="monotone" dataKey="custom_tokens" name="Custom" stackId="1" stroke={CUSTOM_COLOR} fill={CUSTOM_COLOR} fillOpacity={0.3} />
          </AreaChart>
        </ResponsiveContainer>
      </ChartCard>

      {/* By feature */}
      <ChartCard title="Tokens by feature">
        <ResponsiveContainer width="100%" height={Math.max(180, data.byFeature.length * 28)}>
          <BarChart data={data.byFeature} layout="vertical" margin={{ top: 0, right: 12, left: 8, bottom: 0 }}>
            <XAxis type="number" tick={{ fontSize: 10 }} tickFormatter={fmt} />
            <YAxis type="category" dataKey="feature" tick={{ fontSize: 10 }} width={130} />
            <Tooltip formatter={(v) => fmt(Number(v))} />
            <Bar dataKey="total_tokens" name="tokens" fill="#8b5cf6" radius={[0, 4, 4, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

      {/* Top users */}
      {data.byUser.length > 0 && (
        <ChartCard title="Top users by tokens" hint="red = on the global key">
          <ResponsiveContainer width="100%" height={Math.max(160, data.byUser.length * 26)}>
            <BarChart data={data.byUser} layout="vertical" margin={{ top: 0, right: 12, left: 8, bottom: 0 }}>
              <XAxis type="number" tick={{ fontSize: 10 }} tickFormatter={fmt} />
              <YAxis type="category" dataKey="display_name" tick={{ fontSize: 10 }} width={130} />
              <Tooltip formatter={(v) => fmt(Number(v))} />
              <Bar dataKey="total_tokens" name="tokens" radius={[0, 4, 4, 0]}>
                {data.byUser.map((u) => (
                  <Cell key={u.user_id} fill={u.global_tokens > 0 ? GLOBAL_COLOR : CUSTOM_COLOR} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      )}
    </div>
  );
}
