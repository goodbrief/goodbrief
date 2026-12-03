export interface RankableMarket {
  market_id: string;
  yes_price: number | null;
  volume_total: number;
  closed: boolean;
}

export function rankPolymarketMarkets<T extends RankableMarket>(markets: T[]): T[] {
  return [...markets].sort((a, b) =>
    Number(a.closed) - Number(b.closed)
    || (b.yes_price ?? -1) - (a.yes_price ?? -1)
    || b.volume_total - a.volume_total,
  );
}

export function polymarketChartDomain(
  rows: Record<string, unknown>[],
  marketIds: string[],
): [number, number] {
  let maximum = 0;
  for (const row of rows) {
    for (const id of marketIds) {
      const value = row[id];
      if (typeof value === "number" && Number.isFinite(value)) maximum = Math.max(maximum, value);
    }
  }
  return [0, Math.min(100, Math.max(5, Math.ceil((maximum * 1.15) / 5) * 5))];
}
