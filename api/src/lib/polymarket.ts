// Polymarket Gamma API client + snapshot/article rendering for the
// `feed_type='polymarket'` feeds. Public REST, no auth, generous rate limits
// (4000/10s overall, 500/10s on /events). Cloudflare-throttled.
//
// Docs: https://docs.polymarket.com/developers/gamma-markets-api/gamma-structure

import { escapeHtml } from "./html.js";

const GAMMA_BASE = "https://gamma-api.polymarket.com";

export interface GammaMarket {
  id: string;
  question: string;
  outcomes: string;        // JSON-stringified array, e.g. '["Yes","No"]'
  outcomePrices: string;   // JSON-stringified array, e.g. '["0.31","0.69"]'
  volume?: string;
  volumeNum?: number;
  volume24hr?: number;
  liquidityNum?: number;
  closed: boolean;
  active?: boolean;
  groupItemTitle?: string;
  endDate?: string;
}

export interface GammaEvent {
  id: string;
  slug: string;
  title: string;
  description?: string;
  image?: string;
  icon?: string;
  endDate?: string;
  closed: boolean;
  active?: boolean;
  volume?: number;
  liquidity?: number;
  volume24hr?: number;
  volume1wk?: number;
  markets: GammaMarket[];
}

export interface ParsedPolymarketUrl {
  type: "event" | "market";
  slug: string;
}

/** Parse a polymarket.com URL into {type, slug}. Handles locale prefixes (/de/, /es/, ...). */
export function parsePolymarketUrl(input: string): ParsedPolymarketUrl | null {
  const s = input.trim();
  // Accept bare slug
  if (/^[a-z0-9-]{5,}$/i.test(s) && !s.includes("/")) {
    return { type: "event", slug: s };
  }
  const m = s.match(/polymarket\.com\/(?:[a-z]{2}\/)?(event|market)\/([^/?#]+)/i);
  if (!m) return null;
  return { type: m[1] as "event" | "market", slug: m[2] };
}

export async function fetchEventBySlug(slug: string): Promise<GammaEvent | null> {
  const res = await fetch(`${GAMMA_BASE}/events?slug=${encodeURIComponent(slug)}`);
  if (!res.ok) throw new Error(`Gamma /events ${res.status}`);
  const arr = await res.json() as GammaEvent[];
  return arr[0] || null;
}

export interface MarketSnapshot {
  market_id: string;
  question: string;
  group_title: string | null;
  outcomes: string[];
  prices: number[];
  yes_price: number | null;     // index of "Yes" if present, else first outcome
  volume_total: number;
  volume_24hr: number;
  closed: boolean;
  end_date: string | null;
}

export interface EventSnapshot {
  event_id: string;
  event_slug: string;
  event_title: string;
  event_image: string | null;
  event_end_date: string | null;
  event_closed: boolean;
  event_volume_total: number;
  event_volume_24hr: number;
  markets: MarketSnapshot[];
}

export function summarizeEvent(event: GammaEvent): EventSnapshot {
  return {
    event_id: event.id,
    event_slug: event.slug,
    event_title: event.title,
    event_image: event.image || event.icon || null,
    event_end_date: event.endDate || null,
    event_closed: !!event.closed,
    event_volume_total: Number(event.volume) || 0,
    event_volume_24hr: Number(event.volume24hr) || 0,
    markets: (event.markets || []).map((m) => {
      let outcomes: string[] = [];
      let prices: number[] = [];
      try { outcomes = JSON.parse(m.outcomes || "[]"); } catch { /* skip */ }
      try { prices = (JSON.parse(m.outcomePrices || "[]") as string[]).map(Number); } catch { /* skip */ }
      const yesIdx = outcomes.findIndex((o) => o.toLowerCase() === "yes");
      const yesPrice = yesIdx >= 0 ? prices[yesIdx] : (prices[0] ?? null);
      return {
        market_id: m.id,
        question: m.question,
        group_title: m.groupItemTitle || null,
        outcomes,
        prices,
        yes_price: Number.isFinite(yesPrice as number) ? (yesPrice as number) : null,
        volume_total: Number(m.volumeNum ?? m.volume) || 0,
        volume_24hr: Number(m.volume24hr) || 0,
        closed: !!m.closed,
        end_date: m.endDate || null,
      };
    }),
  };
}

/** Render an HTML card summarising the event + each sub-market with current prices,
 *  change-since-last-snapshot, and 24h/total volume. Used as the article body. */
export function renderEventCard(snap: EventSnapshot, prev: EventSnapshot | null): string {
  const fmtPct = (n: number | null) => (n == null ? "—" : `${(n * 100).toFixed(1)}%`);
  const fmtUSD = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

  const rows = snap.markets.map((m, i) => {
    const prevM = prev?.markets?.find((p) => p.market_id === m.market_id);
    const old = prevM?.yes_price ?? null;
    const cur = m.yes_price;
    const delta = old != null && cur != null ? cur - old : null;
    const deltaColor = delta == null ? "#9ca3af" : delta >= 0 ? "#059669" : "#dc2626";
    const deltaLabel = delta == null
      ? "—"
      : `${delta >= 0 ? "+" : ""}${(delta * 100).toFixed(1)}pts`;
    const resolvedBadge = m.closed
      ? ` <span style="font-size:10px;background:#dbeafe;color:#1e3a8a;padding:1px 6px;border-radius:999px;margin-left:4px">resolved</span>`
      : "";
    return `<tr>
      <td style="padding:6px 8px;border-bottom:1px solid #f1f1ef">${escapeHtml(m.group_title || m.question)}${resolvedBadge}</td>
      <td style="padding:6px 8px;text-align:right;font-variant-numeric:tabular-nums;border-bottom:1px solid #f1f1ef">${fmtPct(cur)}</td>
      <td style="padding:6px 8px;text-align:right;color:${deltaColor};font-variant-numeric:tabular-nums;border-bottom:1px solid #f1f1ef">${deltaLabel}</td>
      <td style="padding:6px 8px;text-align:right;font-variant-numeric:tabular-nums;border-bottom:1px solid #f1f1ef">${fmtUSD(m.volume_24hr)}</td>
      <td style="padding:6px 8px;text-align:right;font-variant-numeric:tabular-nums;border-bottom:1px solid #f1f1ef">${fmtUSD(m.volume_total)}</td>
    </tr>`;
  }).join("");

  const headerVolDelta = prev
    ? snap.event_volume_total - prev.event_volume_total
    : null;
  const headerSummary = prev
    ? `24h volume <strong>${fmtUSD(snap.event_volume_24hr)}</strong>; total volume <strong>${fmtUSD(snap.event_volume_total)}</strong>${headerVolDelta != null && headerVolDelta > 0 ? ` (+${fmtUSD(headerVolDelta)} since last)` : ""}.`
    : `24h volume <strong>${fmtUSD(snap.event_volume_24hr)}</strong>; total volume <strong>${fmtUSD(snap.event_volume_total)}</strong>.`;

  const endStr = snap.event_end_date ? snap.event_end_date.slice(0, 10) : "—";
  const url = `https://polymarket.com/event/${snap.event_slug}`;

  return `<div style="font-family:system-ui,-apple-system,sans-serif">
  <p style="margin:0 0 6px;font-size:14px;color:#374151">Resolves <strong>${endStr}</strong>. ${headerSummary}</p>
  <table style="width:100%;border-collapse:collapse;font-size:13px;margin:8px 0">
    <thead>
      <tr style="border-bottom:2px solid #e5e7eb;color:#6b7280;font-size:11px;text-transform:uppercase;letter-spacing:0.04em">
        <th style="padding:6px 8px;text-align:left">Market</th>
        <th style="padding:6px 8px;text-align:right">Yes %</th>
        <th style="padding:6px 8px;text-align:right">Δ since last</th>
        <th style="padding:6px 8px;text-align:right">24h vol</th>
        <th style="padding:6px 8px;text-align:right">Total vol</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>
  <p style="font-size:12px;color:#6b7280;margin:0"><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" style="color:#0066cc;text-decoration:none">View on Polymarket →</a></p>
</div>`;
}

export type ArticleTrigger = "discovery" | "resolution" | "move";

export interface ArticleEmission {
  title: string;
  trigger: ArticleTrigger;
  /** Signed move in points (0–100) for trigger='move'. */
  delta_pts?: number;
  /** Market label whose move triggered emission. */
  market_label?: string;
}

/** Move threshold (decimal fraction) — anything below this on a check-in is treated
 *  as no-news and suppresses article emission. The snapshot is still recorded so the
 *  chart progresses. Roughly chosen: 5pts on a binary market is usually a real signal. */
export const MOVE_EMIT_THRESHOLD = 0.05;

/** Decide whether this sync should emit an article. Returns null when nothing
 *  notable happened (snapshot still stored, recap stays quiet). */
export function shouldEmitArticle(snap: EventSnapshot, prev: EventSnapshot | null): ArticleEmission | null {
  if (!prev) {
    return { title: `📊 Tracking: ${snap.event_title}`, trigger: "discovery" };
  }
  if (snap.event_closed && !prev.event_closed) {
    return { title: `✅ Resolved: ${snap.event_title}`, trigger: "resolution" };
  }
  let maxDelta = 0;
  let maxLabel = "";
  for (const m of snap.markets) {
    const p = prev.markets.find((x) => x.market_id === m.market_id);
    if (!p || m.yes_price == null || p.yes_price == null) continue;
    const d = m.yes_price - p.yes_price;
    if (Math.abs(d) > Math.abs(maxDelta)) {
      maxDelta = d;
      maxLabel = m.group_title || m.question;
    }
  }
  if (Math.abs(maxDelta) >= MOVE_EMIT_THRESHOLD) {
    const sign = maxDelta > 0 ? "📈" : "📉";
    const pts = `${maxDelta > 0 ? "+" : ""}${(maxDelta * 100).toFixed(0)}pts`;
    return {
      title: `${sign} ${snap.event_title}: ${maxLabel} ${pts}`,
      trigger: "move",
      delta_pts: Math.round(maxDelta * 1000) / 10,
      market_label: maxLabel,
    };
  }
  return null;
}
