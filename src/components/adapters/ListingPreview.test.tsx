import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ListingDefinition } from "../../../api/src/adapterEngine/listing/types";
import { ListingPreview } from "./ListingPreview";

// A browser cannot load the server-side redirect resolver or its Node transport.
vi.mock("../../../api/src/adapterEngine/helpers/resolveRedirects", () => {
  throw new Error("ListingPreview imported the server redirect resolver");
});

afterEach(cleanup);

function selectTab(name: string) {
  fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });
}

const view: ListingDefinition = {
  version: 1, label: "Workshop classifieds", icon: "grid",
  card: { title: "title", subtitle: "note", price: "price", image: "photo", link: "url", badges: ["category"] },
  dedup: { label: "Combine editions", step: { helper: "dedupByFields", params: {
    fields: ["title"], dateField: "listed", keep: "latest", order: "input",
  } } },
  filters: [
    { kind: "contains", name: "query", label: "Find a title", step: { helper: "normalizeText", params: { field: "title" } } },
    { kind: "range", name: "price", label: "Price", step: { helper: "plausibleRange", params: { field: "price" } } },
  ],
  statistics: [
    { kind: "summary", label: "Summary", measures: [{ label: "Count", step: { helper: "count", params: {} } }] },
    { kind: "groupedTable", label: "By category", group: { helper: "groupByField", params: { field: "category" } },
      measures: [{ label: "Maximum", step: { helper: "max", params: { field: "price" } } }] },
  ],
};
const deps = { timeZone: "UTC", now: Date.parse("2024-05-01"),
  network: { allowedOrigins: ["https://example.com"], pathPrefixes: ["/list"] } };
const desk = { title: "<em>Desk</em>", note: "Desk edition", price: 12, listed: "2024-03-01", category: "Furniture",
  url: "https://example.com/list/desk", photo: "https://example.com/list/photo" };

it("renders literal content and permits only safe links and lazy images within the owner's URL policy", () => {
  const { container } = render(<ListingPreview viewDefinition={view} deps={deps} records={[
    desk, { ...desk, title: "Shelf", photo: "http://example.com/list/photo", url: "javascript:void(0)" },
    { ...desk, title: "Lamp", photo: "https://example.org/list/photo", url: "https://example.com/listing/off-path" },
  ]} />);
  selectTab("Listings");
  expect(screen.getByRole("region", { name: view.label })).toBeInTheDocument();
  const link = screen.getByRole("link", { name: "<em>Desk</em>" });
  expect(link).toHaveAttribute("href", desk.url);
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  expect(container.querySelector("em")).toBeNull();
  expect(screen.getAllByRole("link")).toHaveLength(1);
  const images = container.querySelectorAll("img");
  expect(images).toHaveLength(1);
  expect(images[0]).toHaveAttribute("loading", "lazy");
  expect(images[0]).toHaveAttribute("src", desk.photo);
  expect(images[0]).toHaveAttribute("referrerpolicy", "no-referrer");
  expect(images[0]).not.toHaveAttribute("crossorigin");
  expect(images[0]).toHaveAttribute("alt", "");
  fireEvent.error(images[0]);
  expect(images[0]).not.toBeVisible();
});

it("updates cards, counts and grouped statistics on filter, dedup and clear", () => {
  render(<ListingPreview viewDefinition={view} deps={deps} records={[
    desk, { ...desk, price: 38, listed: "2024-04-01" }, { ...desk, title: "Lamp", category: "Lights", price: 1 },
  ]} />);
  expect(screen.getByRole("tab", { name: "Dashboard" })).toHaveAttribute("aria-selected", "true");
  selectTab("Listings");
  fireEvent.click(screen.getByRole("button", { name: "Combine editions" }));
  expect(screen.getByRole("status")).toHaveTextContent("2 listings");
  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  fireEvent.change(screen.getByLabelText("Find a title"), { target: { value: "dEsK" } });
  expect(screen.getByRole("status")).toHaveTextContent("1 listing");
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  selectTab("Dashboard");
  expect(within(screen.getByRole("table")).getByRole("cell", { name: "38" })).toBeInTheDocument();
  selectTab("Listings");
  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  fireEvent.change(screen.getByLabelText("Maximum"), { target: { value: "15" } });
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  selectTab("Dashboard");
  expect(within(screen.getByRole("table")).getByRole("cell", { name: "12" })).toBeInTheDocument();
  selectTab("Listings");
  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  fireEvent.change(screen.getByLabelText("Minimum"), { target: { value: "15" } });
  expect(screen.getByRole("status")).toHaveTextContent("0 listings");
  fireEvent.change(screen.getByLabelText("Minimum"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Maximum"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Find a title"), { target: { value: "" } });
  expect(screen.getByRole("status")).toHaveTextContent("2 listings");
});

it("allows an unbroken badge to wrap inside the listing card", () => {
  const category = "x".repeat(120);
  render(<ListingPreview viewDefinition={view} deps={deps} records={[{ ...desk, category }]} />);
  selectTab("Listings");
  // jsdom checks the wrapping rule. The browser verifier measures the card.
  expect(within(screen.getByRole("list", { name: "Listings" })).getByText(category)).toHaveClass("break-all");
});

it("keeps locality chips in a single scrolling row on both tabs", () => {
  const localities = Array.from({ length: 30 }, (_, i) => `Locality ${i + 1}`);
  const filters: ListingDefinition["filters"] = [{
    kind: "enum", name: "locality", label: "Locality", minimumOptions: 2,
    step: { helper: "groupByField", params: { field: "locality" } },
    chips: { helper: "mapLabel", params: { field: "locality", table: [] } },
  }];
  const records = localities.flatMap(locality => [{ ...desk, locality }, { ...desk, locality }]);
  render(<ListingPreview viewDefinition={{ ...view, filters }} deps={deps}
    records={[...records, { ...desk, locality: "Single observation" }]} />);

  for (const tab of ["Dashboard", "Listings"]) {
    selectTab(tab);
    const group = screen.getByRole("group", { name: "Locality" });
    expect(group).toHaveClass("max-w-full", "flex-nowrap", "overflow-x-auto", "scrollbar-hide");
    expect(group).not.toHaveClass("flex-wrap");
    expect(within(group).getAllByRole("button")).toHaveLength(31);
  }
});

it("omits transport URLs copied into captions and grouped labels", () => {
  const tracking = "https://click.example.com/open?id=sample";
  render(<ListingPreview viewDefinition={view} deps={deps} records={[{ ...desk, note: tracking, category: tracking }]} />);
  selectTab("Listings");
  expect(screen.queryByText(tracking)).toBeNull();
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  selectTab("Dashboard");
  expect(within(screen.getByRole("table")).getByRole("rowheader", { name: "—" })).toBeInTheDocument();
});
