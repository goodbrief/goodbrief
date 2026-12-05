import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ModuleEditor from "./ModuleEditor";
import { initialModule } from "./moduleDraft";
import { geocode } from "./widgetInputs";

vi.mock("@/lib/http", () => ({ http: {} }));

vi.mock("./widgetInputs", async importOriginal => ({
  ...await importOriginal<typeof import("./widgetInputs")>(),
  geocode: vi.fn(),
}));

afterEach(cleanup);

function open(renderer: "weather" | "markets") {
  const initial = { ...initialModule({ kind: "data_widget", renderer }), title: "Sample outlook", key: "sample_outlook" };
  const save = vi.fn();
  render(<ModuleEditor initial={initial} feeds={[]} registry={[]} onSave={save}
    onPreview={vi.fn()} onEdit={vi.fn()} onCancel={vi.fn()} />);
  return save;
}

describe("Edition widget configuration", () => {
  it("includes the pending location in the widget draft before saving", async () => {
    let finish: (location: Awaited<ReturnType<typeof geocode>>) => void;
    vi.mocked(geocode).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const save = open("weather");
    fireEvent.change(screen.getByLabelText("Find a location"), { target: { value: "Sample city" } });
    fireEvent.click(screen.getByRole("button", { name: "Add location" }));
    const submit = screen.getByRole("button", { name: "Save section" });
    expect(submit).toBeDisabled();
    expect(screen.getByRole("button", { name: "Preview draft" })).toBeDisabled();
    fireEvent.click(submit);
    expect(save).not.toHaveBeenCalled();

    await act(async () => finish({ name: "Sample city", lat: 1, lon: 2 }));
    fireEvent.change(screen.getByLabelText("Forecast days"), { target: { value: "5" } });
    fireEvent.click(screen.getByLabelText("wind"));
    fireEvent.click(submit);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      widget_config: { forecastDays: 5, metrics: ["wind"], locations: [{ id: expect.any(String), city: "Sample city", lat: 1, lon: 2 }] },
    }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Sample city" }));
    fireEvent.click(submit);
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
      widget_config: { forecastDays: 5, metrics: ["wind"], locations: [] },
    }));
  });

  it("validates and normalizes ticker symbols and preserves the edition timeframes", () => {
    const save = open("markets");
    const symbol = screen.getByLabelText("Ticker symbol");
    const add = screen.getByRole("button", { name: "Add symbol" });
    fireEvent.change(symbol, { target: { value: "invalid symbol" } });
    fireEvent.click(add);
    expect(screen.getByRole("alert")).toHaveTextContent(/valid.*symbol/i);
    fireEvent.change(symbol, { target: { value: " smpl " } });
    fireEvent.click(add);
    fireEvent.change(symbol, { target: { value: "smpl" } });
    fireEvent.click(add);
    expect(screen.getByRole("alert")).toHaveTextContent(/already in list/i);
    fireEvent.change(screen.getByLabelText("Timeframe", {exact:true}), { target: { value: "ytd" } });
    fireEvent.change(screen.getByLabelText("Second timeframe"), { target: { value: "1w" } });
    fireEvent.click(screen.getByRole("button", { name: "Save section" }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      widget_config: { timeframe: "ytd", timeframe2: "1w", tickers: [{ symbol: "SMPL", label: "SMPL", type: "stock" }] },
    }));
    fireEvent.click(screen.getByRole("button", { name: "Remove SMPL" }));
    fireEvent.click(screen.getByRole("button", { name: "Save section" }));
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
      widget_config: { timeframe: "ytd", timeframe2: "1w", tickers: [] },
    }));
  });
});
