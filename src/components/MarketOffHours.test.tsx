import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import MarketOffHours from "./MarketOffHours";
const quote = { kind: "post" as const, label: "After-hours", symbol: "AAPL", currency: "USD", price: 100.25,
  change: 0.25, asOf: Date.parse("2026-11-09T22:30:00Z") / 1000, expiresAt: 1 };
afterEach(cleanup);
describe("live quote vs saved recap presentation", () => {
  it("does not show an expired live quote", () => {
    render(<MarketOffHours quote={quote} />);
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });
  it("keeps historical recap snapshots visible with their original timestamp", () => {
    render(<MarketOffHours quote={quote} snapshot />);
    expect(screen.getByText("After-hours")).toBeInTheDocument();
    expect(screen.getByText("As of 2026-11-09 22:30 UTC")).toBeInTheDocument();
    expect(screen.getByText("$100.25")).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveAccessibleName(expect.stringContaining("regular-session close"));
  });
  it("orders price, session label and change to align with the regular price", () => {
    render(<MarketOffHours quote={quote} snapshot />);
    const row = screen.getByRole("note");
    expect(Array.from(row.children).slice(0, 3).map(node => node.textContent)).toEqual(["$100.25", "After-hours", "+0.25%"]);
  });
  it("uses the saved canonical recap price without appending another currency", () => {
    render(<MarketOffHours quote={{...quote, formattedPrice:"CHF 100.25"}} snapshot />);
    expect(screen.getByText("CHF 100.25")).toBeInTheDocument();
    expect(screen.queryByText(/100\.25 USD/)).not.toBeInTheDocument();
  });
  it("labels custom proxies generically instead of calling every proxy Nasdaq", () => {
    render(<MarketOffHours quote={{ ...quote, kind: "futures", symbol: "TEST=F", label: "Test future", proxy: true, proxyFor: "^TEST" }} snapshot />);
    expect(screen.getByText("Test future (TEST=F) · proxy for ^TEST")).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveAccessibleName(expect.stringContaining("custom proxy for ^TEST"));
    expect(screen.getByRole("note").getAttribute("title")).not.toContain("Nasdaq Composite");
  });
  it("keeps the automatic Nasdaq futures name concise in recaps", () => {
    render(<MarketOffHours quote={{ ...quote, kind:"futures", symbol:"NQ=F", label:"Nasdaq-100 futures", proxy:true }} snapshot />);
    expect(screen.getByText("Nasdaq-100 futures (NQ=F)")).toBeInTheDocument();
    expect(screen.queryByText(/not.*Nasdaq Composite/)).not.toBeInTheDocument();
  });
});
