import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
export interface MarketOffHoursQuote {
  formattedPrice?: string;
  kind: "futures" | "pre" | "post";
  symbol: string;
  label: string;
  proxy?: boolean;
  proxyFor?: string;
  price: number;
  change: number;
  currency: string;
  asOf: number;
  expiresAt: number;
}
export default function MarketOffHours({ quote, snapshot = false }: { quote?: MarketOffHoursQuote; snapshot?: boolean }) {
  const { displayZone: timeZone } = useReaderTimeZone();
  if (!quote || !Number.isFinite(quote.price) || !Number.isFinite(quote.change) ||
      !Number.isFinite(quote.asOf) || !Number.isFinite(quote.expiresAt) ||
      (!snapshot && quote.expiresAt <= Date.now())) return null;
  const label = quote.kind === "futures" ? (snapshot
    ? `${quote.label} (${quote.symbol})${quote.proxyFor ? ` · proxy for ${quote.proxyFor}` : ""}`
    : quote.proxy ? `${quote.symbol.replace(/=F$/, "")} proxy` : "Futures") : quote.label;
  const baseline = quote.kind === "futures" ? "its own previous close" : "the regular-session close";
  const price = quote.price.toLocaleString("en-US", { minimumFractionDigits: quote.price < 10 ? 4 : 2, maximumFractionDigits: quote.price < 10 ? 4 : 2 });
  const snapshotPrice = quote.formattedPrice ?? (/^[A-Z]{3}$/.test(quote.currency)
    ? quote.price.toLocaleString("en-US", { style: "currency", currency: quote.currency, minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : `${quote.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${quote.currency}`);
  const change = `${quote.change >= 0 ? "+" : ""}${quote.change.toFixed(2)}%`;
  const date = new Date(quote.asOf * 1000);
  if (!Number.isFinite(date.getTime())) return null;
  const proxy = quote.proxyFor ? ` (custom proxy for ${quote.proxyFor})`
    : quote.proxy && !snapshot ? " (proxy, not the Nasdaq Composite)" : "";
  const detail = `${quote.label}${proxy} (${quote.symbol}): ${snapshot ? snapshotPrice : `${price} ${quote.currency}`}, ${change} vs ${baseline}. As of ${date.toLocaleString(undefined, { timeZone })}. Quotes may be delayed.`;
  return (
    <div className="mt-1 grid min-w-0 grid-cols-[auto_minmax(0,1fr)_4rem] items-baseline gap-x-2 text-[10px] leading-tight"
      role="note" aria-label={detail} title={detail}>
      <span className="shrink-0 tabular-nums text-muted-foreground">{snapshot ? snapshotPrice : price}</span>
      <span className="min-w-0 truncate text-center text-muted-foreground">{label}</span>
      <span className={`w-16 shrink-0 text-right font-medium tabular-nums ${quote.change >= 0 ? "text-market-up" : "text-market-down"}`}>{change}</span>
      {snapshot && <time dateTime={date.toISOString()} className="col-span-3 mt-0.5 text-muted-foreground">
        As of {date.toISOString().slice(0, 16).replace("T", " ")} UTC
      </time>}
    </div>
  );
}
