import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { AppRouteProvider } from "@/hooks/useAppRoute";
import type { ListingPage, StatisticBlock } from "../../../api/src/adapterEngine/listing/types";
import { ListingStatistics } from "./ListingStatistics";
import { ListingPanel } from "./ListingPanel";
import ListingView from "./ListingView";
import { http } from "@/lib/http";

vi.mock("@/lib/firebase-auth", () => ({ getIdToken: async () => null }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("formats years without grouping and omits empty table and chart sections", () => {
  const blocks: StatisticBlock[] = [
    { kind: "summary", label: "Vehicle stock", values: [
      { label: "Median registration year", value: 2021, display: { format: "year", compact: true } },
      { label: "Distance", value: 2021, display: { suffix: "km" } },
    ] },
    { kind: "groupedTable", year: true, label: "Year over year", columns: ["Price"], rows: [] },
    { kind: "groupedTable", label: "Empty locations", columns: ["Price"], rows: [] },
    { kind: "timeSeries", label: "Monthly prices", points: [] },
    { kind: "histogram", label: "Price distribution", buckets: [] },
    { kind: "groupedTable", label: "By location", columns: ["Year", "Price"], displays: [{ format: "year" }, null],
      rows: [{ key: "north", label: "North", values: [2021, 2021] }] },
  ];
  render(<>{blocks.map(block => <ListingStatistics key={block.label} block={block} blocks={blocks}
    onSelect={vi.fn()} onListings={vi.fn()} />)}</>);
  const summary = within(screen.getByRole("region", { name: "Vehicle stock" }));
  expect(summary.getByText("2021")).toBeVisible();
  expect(summary.getByText("2’021 km")).toBeVisible();
  const table = within(screen.getByRole("table", { name: "By location" }));
  expect(table.getByRole("cell", { name: "2021" })).toBeVisible();
  expect(table.getByRole("cell", { name: "2’021" })).toBeVisible();
  expect(screen.getAllByRole("region")).toHaveLength(2);
});

it("renders the bordered filter row only when there are filter controls", () => {
  const model: ListingPage = {
    label: "Stock", icon: "list", page: 1, pageSize: 50, pages: 1, total: 0, rawTotal: 0,
    filters: [], appliedFilters: {}, dedup: false, search: true, sortFields: [], hasStatistics: false, cards: [],
  };
  const props = { state: {}, setState: vi.fn(), tab: "listings" as const, setTab: vi.fn() };
  const { container, rerender } = render(<ListingPanel {...props} model={model} />);
  expect(screen.getByRole("searchbox", { name: "Search listings" })).toBeVisible();
  expect(container.querySelector(".border-b")).toBeNull();

  rerender(<ListingPanel {...props} model={{
    ...model, filters: [{ name: "quantity", label: "Quantity", kind: "range", options: [] }],
  }} />);
  expect(container.querySelector(".border-b")).toContainElement(screen.getByRole("button", { name: "Filters" }));
  rerender(<ListingPanel {...props} emails={<p>Delivery history</p>} model={{ ...model, total: 5, rawTotal: 6 }} />);
  expect(screen.getByRole("tab", { name: "Listings (5)" })).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("5 listings");
});

it("opens the dashboard immediately and loads filtered statistics when returning from the grid", async () => {
  const path = "/records/listings/sample";
  const page = {
    label: "Stock", icon: "list", sortFields: ["quantity"], hasStatistics: true, filters: [], appliedFilters: {}, search: true,
    page: 1, pages: 2, total: 51, cards: [{ title: "First item", badges: [] }]
  };
  const get = vi.spyOn(http, "get").mockImplementation(async (url, options) => {
    const state = JSON.parse(String(options.query.state));
    if (url.endsWith("/statistics")) return [{ kind: "summary", label: "Supply", values: [{ label: "Count", value: state.q ? 1 : 51 }] }];
    return { ...page, page: state.page ?? 1, cards: [{ title: state.page === 2 ? "Last item" : "First item", badges: [] }] };
  });
  render(<MemoryRouter><AppRouteProvider><ListingView path={path} /></AppRouteProvider></MemoryRouter>);
  expect(await screen.findByText("Supply")).toBeVisible();
  expect(screen.getByRole("tab", { name: "Dashboard" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("list", { name: "Listings" })).toBeNull();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Listings" }), { button: 0 });
  expect(await screen.findByText("First item")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(await screen.findByText("Last item")).toBeVisible();
  expect(get.mock.calls.filter(([url]) => url.endsWith("/statistics"))).toHaveLength(1);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "desk" } });
  expect(await screen.findByText("First item")).toBeVisible();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Dashboard" }), { button: 0 });
  await waitFor(() => expect(get.mock.calls.filter(([url]) => url.endsWith("/statistics"))).toHaveLength(2));
  expect(await screen.findByText("1")).toBeVisible();
});

it.each(["{", '{"filters":{"quantity":null}}'])("recovers from invalid URL state", async encoded => {
  const get = vi.spyOn(http, "get").mockResolvedValue({
    label: "Stock", icon: "list", sortFields: [], filters: [], total: 0, pages: 1, cards: [],
  });
  render(<MemoryRouter initialEntries={["/?" + new URLSearchParams({ listingState: encoded })]}>
    <AppRouteProvider><ListingView path="/records/listings/feed/sample" /></AppRouteProvider>
  </MemoryRouter>);
  expect(screen.getByRole("alert")).toHaveTextContent("Invalid listing view");
  expect(get).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Reset listing view" }));
  expect(await screen.findByText("0 listings")).toBeVisible();
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(get).toHaveBeenCalledTimes(1);
});
