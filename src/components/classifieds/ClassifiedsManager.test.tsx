import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { http } from "@/lib/http";
import { SettingsPagePresentation } from "../settings/SettingsSurface";
import ClassifiedsManager from "./ClassifiedsManager";
import manager from "./ClassifiedsManager.tsx?raw";
import setup from "./ClassifiedsSetup.tsx?raw";
import address from "../SourceAddress.tsx?raw";
import type { ClassifiedsSource } from "@/lib/classifiedsApi";

vi.mock("@/lib/firebase-auth", () => ({ getCurrentUser: () => null }));
vi.mock("@/lib/http", () => ({ http: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));
const source: ClassifiedsSource = { feed_id: "feed", title: "Workshop offers", category: "Equipment",
  kind: "email", inbound_address: "offers@example.com", accepted_sender: "alerts.example.com",
  feed_paused: false, review_proposal_id: null, status: "active", binding: null, listing_count: 3, last_delivery_at: null };
function open(hash = "") {
  render(<MemoryRouter initialEntries={["/?panel=sources&sub=manage&kind=classifieds" + hash]}>
    <SettingsPagePresentation><ClassifiedsManager feeds={[]} onChange={vi.fn()} /></SettingsPagePresentation>
  </MemoryRouter>);
}
afterEach(() => { cleanup(); vi.resetAllMocks(); sessionStorage.clear(); });
it("shows the empty owner library", async () => {
  vi.mocked(http.get).mockResolvedValue({ sources: [], next_cursor: null });
  open();
  expect(await screen.findByText("No classifieds sources yet.")).toBeVisible();
});
it.each([["needs_setup", "Needs setup"], ["shadow", "Shadow"], ["active", "Active"], ["paused", "Paused"]])(
  "opens the %s source from the manage list and links its own listings", async (status, label) => {
    vi.mocked(http.get).mockResolvedValue({ sources: [{ ...source, status }], next_cursor: null });
    open();
    expect(await screen.findByText("3 listings")).toBeVisible();
    fireEvent.click(await screen.findByRole("link", { name: source.title }));
    expect(await screen.findByRole("heading", { name: source.title })).toBeVisible();
    expect(screen.getByText(label)).toBeVisible();
    expect(screen.getByLabelText("Inbound address")).toHaveValue(source.inbound_address);
    expect(screen.getByText(source.accepted_sender!)).toBeVisible();
    expect(screen.getByRole("link", { name: "Open Listings" })).toHaveAttribute("href", "/?feed=feed&listings=1");
    expect(screen.getByRole("button", { name: status === "paused" ? "Resume" : "Pause" })).toBeVisible();
});
it("preserves the create form when the owner cap is reached", async () => {
  vi.mocked(http.post).mockRejectedValue(new Error("Classifieds source limit reached"));
  open("#create");
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Tools" } });
  fireEvent.click(screen.getByRole("button", { name: "Create source" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Classifieds source limit reached");
  expect(screen.getByLabelText("Title")).toHaveValue("Tools");
});
it("prefills and collapses each stored email independently and keeps inline edits", async () => {
  const messages = ["Tools for sale", "Delivery receipt"].map((title, i) => ({
    id: "mail-" + i, title, content: title + " body", content_source: "newsletter", feed_id: source.feed_id,
  }));
  vi.mocked(http.get).mockImplementation(async path => {
    if (path === "/api/classifieds") return { sources: [source], next_cursor: null };
    if (path === "/api/articles") return messages;
    return messages.find(message => path === "/api/articles/" + message.id);
  });
  open("#feed/setup");
  for (const [i, label] of ["Listing sample", "Non-listing sample"].entries()) {
    const group = within(await screen.findByRole("group", { name: label }));
    const picker = await group.findByRole("combobox", { name: label + " stored email" });
    fireEvent.keyDown(picker, { key: "Enter" });
    fireEvent.click(screen.getByRole("option", { name: messages[i].title }));
    const edit = await group.findByText("Edit subject and body");
    expect(group.getByLabelText("Email body")).not.toBeVisible();
    fireEvent.click(edit);
    expect(group.getByLabelText("Subject")).toHaveValue(messages[i].title);
    expect(group.getByLabelText("Email body")).toHaveValue(messages[i].content);
    fireEvent.change(group.getByLabelText("Subject"), { target: { value: "Edited " + i } });
    fireEvent.click(edit);
  }
  expect(vi.mocked(http.get).mock.calls.filter(([path]) => path === "/api/articles")).toHaveLength(1);
  const positive = within(screen.getByRole("group", { name: "Listing sample" }));
  fireEvent.click(positive.getByText("Edit subject and body"));
  expect(positive.getByLabelText("Subject")).toHaveValue("Edited 0");
});

it("keeps all classifieds screens inline and uses theme tokens", () => {
  for (const code of [manager, setup, address]) {
    expect(code).not.toMatch(/\b(?:modal|dialog)\b|style\s*=|#[\da-f]{3,8}\b|(?:rgb|hsl)a?\(|(?:bg|text|border)-(?:white|black|(?:red|green|blue|gray|slate|zinc|amber)-\d+)/i);
  }
});

it.each([true, false])("reviews a saved proposal offline and requires a passing test to activate (%s)", async passed => {
  const proposalId = "draft";
  const sample = { passed, items: [{ title: "Drill", available: false, photos: ["https://example.com/photo"] }],
    outcome: "matched", rejected: [], warnings: [] };
  vi.mocked(http.get).mockImplementation(async path => path === "/api/classifieds" ? { sources: [source], next_cursor: null } : {
    proposalId, definitionId: "definition", baseRevision: 0, candidateDigest: "candidate", fixtureDigest: "fixtures", sampleTime: 0,
    candidate: { name: "Workshop bulletin", kind: "newsletter", fields: [{ name: "available", type: "boolean" }],
      view: { listing: { label: "Tools", card: { title: "title", badges: ["available"] } } } },
    result: { passed, positive: [sample], negative: [] },
  });
  vi.mocked(http.post).mockResolvedValue({ receipt: "reviewed" });
  open("#feed/setup/draft");
  expect(await screen.findByRole("heading", { name: "Drill" })).toBeVisible();
  expect(screen.getByText("false")).toBeVisible();
  if (!passed) {
    expect(screen.queryByRole("button", { name: "Activate" })).toBeNull();
    return;
  }
  fireEvent.click(screen.getByRole("button", { name: "Activate" }));
  expect(await screen.findByRole("link", { name: "Open Listings" })).toBeVisible();
  const intent = { operation: "confirm", proposalId, candidateDigest: "candidate", fixtureDigest: "fixtures", baseRevision: 0,
    binding: { feedId: source.feed_id, mode: "active", publishMode: "issue", includeInSearch: false } };
  expect(vi.mocked(http.post).mock.calls).toEqual([
    ["/api/adapter-authoring/receipts", intent, { retry: false }],
    ["/api/adapter-authoring/confirm", { intent, receipt: "reviewed" }, { retry: false }],
  ]);
});
