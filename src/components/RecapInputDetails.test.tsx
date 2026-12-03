import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecapInputDetails, type RecapInputCoverage } from "./RecapInputDetails";
afterEach(cleanup);
const coverage: RecapInputCoverage = { model: "selected-model", measurement: "provider", input_tokens_before: 10000,
  input_tokens_after: 8000, budget_tokens: 12000, source_count: 2, condensed_count: 1, excluded_count: 0,
  sources: [{ ref: 7, article_id: "owned-article", original_chars: 27000, provided_chars: 9000, treatment: "condensed" }] };
describe("recap input transparency", () => {
  it("shows condensed sources and opens their unchanged originals", () => {
    const open = vi.fn(); render(<RecapInputDetails coverage={coverage} refs={[{ ref: 7, title: "Magazine issue" }]} onOpenArticle={open} />);
    expect(screen.getByText(/2 sources · 1 condensed/)).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Input coverage/));
    fireEvent.click(screen.getByRole("button", { name: "Magazine issue" }));
    expect(open).toHaveBeenCalledWith("owned-article");
    expect(screen.getByText(/not guaranteed editorial coverage/)).toBeInTheDocument();
  });
  it("supports complete inputs and labels estimates and selection-cap warnings", () => {
    render(<RecapInputDetails coverage={{ ...coverage, condensed_count: 0, sources: [], measurement: "conservative_bytes",
      selection: { normal_pool_limit_reached: true } }} refs={[]} />);
    expect(screen.getByText(/complete texts supplied/)).toBeInTheDocument();
    expect(screen.getByText(/conservative estimate/)).toBeInTheDocument();
    expect(screen.getByText(/candidate-selection limit was reached/)).toBeInTheDocument();
  });
  it("does not invent historical coverage for older recaps", () => {
    const { container } = render(<RecapInputDetails refs={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
