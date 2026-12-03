import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ post: vi.fn(), preferences: vi.fn(), save: vi.fn(), add: vi.fn() }));
vi.mock("@/lib/http", () => ({ http: { post: mocks.post } }));
vi.mock("@/lib/preferencesApi", () => ({ fetchUserPreferences: mocks.preferences, saveUserPreferences: mocks.save }));
vi.mock("@/lib/api", () => ({ addTickerFeed: mocks.add, removeTickerFeed: vi.fn(), updateFeedSettings: vi.fn() }));
import MarketWidget from "./MarketWidget";

const ticker = { symbol: "^IXIC", label: "Nasdaq", type: "index" };
function quote() {
  return { ...ticker, price: 25000, change: 1, minChange: null, maxChange: null, currency: "USD",
    offHours: { kind: "futures", symbol: "NQ=F", label: "Nasdaq-100 futures", proxy: true,
      price: 28010.25, change: -0.3, currency: "USD", asOf: Date.now() / 1000 - 600, expiresAt: Date.now() + 3600_000 } };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.preferences.mockResolvedValue({ market_watchlist: { tickers: [ticker], timeframe: "1d", showMinMax: false } });
  mocks.post.mockImplementation(async () => ({ quotes: [quote()] }));
  mocks.save.mockResolvedValue(undefined);
  mocks.add.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });
const widget = (props: Record<string, unknown> = {}) => <MarketWidget expanded onToggle={() => {}} {...props} />;

describe("compact market off-hours row", () => {
  it("retains cash price/change and shows a precisely priced, clearly identified futures proxy", async () => {
    const select = vi.fn();
    render(widget({ onSelectFeed: select, feeds: [{ id: "cash-feed", url: "https://feeds.finance.yahoo.com/rss/2.0/headline?s=%5EIXIC&region=US&lang=en-US" }] }));
    expect(await screen.findByText("NQ proxy")).toBeInTheDocument();
    expect(screen.getByText("25,000")).toBeInTheDocument();
    expect(screen.getByText("28,010.25")).toBeInTheDocument();
    expect(screen.getByText("-0.30%")).toBeInTheDocument();
    const note = screen.getByRole("note", { name: /proxy, not the Nasdaq Composite.*own previous close.*As of/ });
    expect(note).toHaveAttribute("title", expect.stringContaining("NQ=F"));
    fireEvent.click(note);
    expect(select).toHaveBeenCalledWith("cash-feed");
    expect(mocks.add).toHaveBeenCalledWith("^IXIC", "Nasdaq");
    expect(mocks.add).not.toHaveBeenCalledWith("NQ=F", expect.anything());
  });
  it.each([["pre", "Pre-market"], ["post", "After-hours"]])("labels %s without a futures disguise", async (kind, label) => {
    mocks.post.mockResolvedValue({ quotes: [{ ...quote(), offHours: { ...quote().offHours, kind, label, proxy: false } }] });
    render(widget());
    expect(await screen.findByText(label)).toBeInTheDocument();
    expect(screen.getByRole("note").getAttribute("aria-label")).toContain("vs the regular-session close");
  });
  it("hides stale secondary quotes rather than calling old data current", async () => {
    mocks.post.mockResolvedValue({ quotes: [{ ...quote(), offHours: { ...quote().offHours, expiresAt: Date.now() - 1 } }] });
    render(widget());
    expect(await screen.findByText("Nasdaq")).toBeInTheDocument();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });
  it("shows off-hours only in 1D, even if a response accidentally carries them on a longer range", async () => {
    render(widget());
    await screen.findByText("NQ proxy");
    fireEvent.click(screen.getByRole("button", { name: "1W" }));
    await waitFor(() => expect(mocks.post).toHaveBeenLastCalledWith("/api/admin/market-data", expect.objectContaining({ timeframe: "1w" })));
    await screen.findByText("Nasdaq");
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1W" })).toHaveAttribute("aria-pressed", "true");
  });
  it("ignores a late 1D response after the user switches tabs", async () => {
    let finish!: (value: unknown) => void;
    mocks.post.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    mocks.post.mockResolvedValue({ quotes: [{ ...quote(), label: "Weekly result" }] });
    render(widget());
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "1W" }));
    await screen.findByText("Weekly result");
    await act(async () => finish({ quotes: [quote()] }));
    expect(screen.getByText("Weekly result")).toBeInTheDocument();
    expect(screen.queryByText("NQ proxy")).not.toBeInTheDocument();
  });
  it("refreshes expanded 1D only while visible, resumes on visibility, and stops on unmount", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(widget()); });
    expect(mocks.post).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(mocks.post).toHaveBeenCalledTimes(2);
    visibility.mockReturnValue("hidden");
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(mocks.post).toHaveBeenCalledTimes(2);
    visibility.mockReturnValue("visible");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(mocks.post).toHaveBeenCalledTimes(3);
    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(mocks.post).toHaveBeenCalledTimes(3);
  });
  it("never polls the long-range tabs", async () => {
    vi.useFakeTimers();
    mocks.preferences.mockResolvedValue({ market_watchlist: { tickers: [ticker], timeframe: "ytd" } });
    await act(async () => { render(widget()); });
    await act(async () => { await vi.advanceTimersByTimeAsync(180_000); });
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });
});

describe("per-ticker off-hours controls", () => {
  async function editor() {
    render(widget());
    await screen.findByText("Nasdaq");
    fireEvent.click(screen.getByRole("button", { name: "Edit watchlist" }));
    return within(screen.getByRole("dialog", { name: "Edit watchlist" }));
  }
  it("defaults legacy watchlists to Automatic and explains the actual source", async () => {
    mocks.post.mockResolvedValue({ quotes: [{ ...quote(), automaticOffHours: "Nasdaq-100 futures (NQ=F) · proxy" }] });
    const dialog = await editor();
    expect(dialog.getByRole("combobox", { name: "Off-hours for Nasdaq" })).toHaveValue("auto");
    expect(dialog.getByText("Nasdaq-100 futures (NQ=F) · proxy")).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("keeps the native fieldset inside a separate scrolling region, with the footer outside it", async () => {
    await editor();
    const panel = screen.getByTestId("watchlist-panel");
    const scroll = screen.getByTestId("watchlist-scroll-region");
    const footer = screen.getByTestId("watchlist-footer");
    expect(panel).toHaveClass("overflow-hidden");
    expect(scroll.tagName).toBe("DIV");
    expect(scroll).toHaveClass("min-h-0", "flex-1", "overflow-y-auto");
    expect(scroll.querySelector("fieldset")).toHaveAccessibleName("Watchlist settings");
    expect(scroll).toContainElement(screen.getByPlaceholderText("Symbol (e.g. AAPL)"));
    expect(scroll).toContainElement(screen.getByText("Show min / max range"));
    expect(scroll).not.toContainElement(footer);
    expect(footer).toHaveClass("shrink-0", "bg-background");
    expect(footer).toContainElement(screen.getByRole("button", { name: "Save" }));
  });
  it("saves Off on the same ticker and immediately requests that policy", async () => {
    const dialog = await editor();
    fireEvent.change(dialog.getByRole("combobox"), { target: { value: "off" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.save).toHaveBeenCalledWith({ market_watchlist: { tickers: [{ ...ticker, offHoursMode: "off" }], timeframe: "1d", showMinMax: false } });
    await waitFor(() => expect(mocks.post).toHaveBeenLastCalledWith("/api/admin/market-data", expect.objectContaining({ symbols: [{ ...ticker, offHoursMode: "off" }] })));
    expect(mocks.add).toHaveBeenCalledTimes(1);
  });
  it("checks a custom futures symbol before saving it, without adding a futures news feed", async () => {
    const dialog = await editor();
    mocks.post.mockImplementation(async path => path.endsWith("validate-future")
      ? { symbol: "TEST=F", label: "Test future" } : { quotes: [quote()] });
    fireEvent.change(dialog.getByRole("combobox"), { target: { value: "custom" } });
    fireEvent.change(dialog.getByRole("textbox", { name: "Futures symbol for Nasdaq" }), { target: { value: "test=f" } });
    fireEvent.click(dialog.getByRole("button", { name: "Check" }));
    expect(await dialog.findByText("Test future · custom proxy for ^IXIC")).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.post).toHaveBeenCalledWith("/api/admin/market-data/validate-future", { symbol: "TEST=F" });
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ market_watchlist: expect.objectContaining({
      tickers: [{ ...ticker, offHoursMode: "custom", futuresSymbol: "TEST=F" }],
    }) }));
    expect(mocks.add).not.toHaveBeenCalledWith("TEST=F", expect.anything());
  });
  it("does not persist missing, unsafe or unavailable custom symbols", async () => {
    const dialog = await editor();
    fireEvent.change(dialog.getByRole("combobox"), { target: { value: "custom" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await dialog.findByRole("alert");
    expect(mocks.save).not.toHaveBeenCalled();
    fireEvent.change(dialog.getByRole("textbox", { name: "Futures symbol for Nasdaq" }), { target: { value: "https://internal/" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(dialog.getByRole("button", { name: "Save" })).not.toBeDisabled());
    expect(mocks.post).not.toHaveBeenCalledWith("/api/admin/market-data/validate-future", expect.anything());
    fireEvent.change(dialog.getByRole("textbox", { name: "Futures symbol for Nasdaq" }), { target: { value: "BAD=F" } });
    mocks.post.mockRejectedValue(new Error("Unavailable"));
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await dialog.findByText(/Could not verify a futures instrument/);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("does not hide failed persistence or discard unsaved choices", async () => {
    const dialog = await editor();
    mocks.save.mockRejectedValueOnce(new Error("Network unavailable"));
    fireEvent.change(dialog.getByRole("combobox"), { target: { value: "off" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("Watchlist could not be saved");
    expect(dialog.getByRole("combobox")).toHaveValue("off");
    expect(mocks.add).toHaveBeenCalledTimes(1);
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
  it("drops an unfinished custom draft when switching back to Automatic", async () => {
    const dialog = await editor();
    fireEvent.change(dialog.getByRole("combobox"), { target: { value: "custom" } });
    fireEvent.change(dialog.getByRole("textbox", { name: "Futures symbol for Nasdaq" }), { target: { value: "" } });
    fireEvent.change(dialog.getByRole("combobox"), { target: { value: "auto" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ market_watchlist: expect.objectContaining({ tickers: [{ ...ticker, offHoursMode: "auto" }] }) }));
  });
  it("ignores a pending old quote when the same ticker's policy changes", async () => {
    let finish!: (value: unknown) => void;
    mocks.post.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    mocks.post.mockImplementation(async (_path, body) => ({ quotes: [{ ...quote(), ...body.symbols[0], offHours: undefined }] }));
    render(widget());
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Edit watchlist" }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByRole("combobox"), { target: { value: "off" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
    await screen.findByText("Nasdaq");
    await act(async () => finish({ quotes: [quote()] }));
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });
});
