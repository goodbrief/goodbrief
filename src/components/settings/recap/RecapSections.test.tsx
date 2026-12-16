import { cleanup,fireEvent,render,screen,waitFor,within } from "@testing-library/react";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { http } from "@/lib/http";
import type { Edition,ModuleInput,ModuleTypeInfo,RecapModule } from "@/lib/recapModulesApi";
import RecapSections from "./RecapSections";

vi.mock("@/lib/firebase-auth", () => ({}));
vi.mock("@/lib/http", () => ({ http: { get: vi.fn(), patch: vi.fn(), post: vi.fn() } }));
const base = "/api/recap-modules";
const editionPath = base + "/editions/sample";
const sample: Edition = { id: "sample", key: "daily", label: "Daily edition", version: 3, enabled: true,
  email_enabled: false, deduplicate: true, period_mode: "default", schedule: { hour: 8, days: [] } };
const catalog: ModuleTypeInfo[] = [
  { kind: "prose", renderers: ["prose_sections"] }, { kind: "images", renderers: ["image_gallery", "image_thumbnails"] },
  { kind: "data_widget", renderers: ["weather", "markets"] },
  { kind: "custom", renderers: ["list"], registry: [{ id: "sample_code", owner: "operator-overlay", version: 2, description: "Select matching items.",
    permissions: { data: ["article"], network: false, secrets: false }, limits: { items: 10, timeMs: 100, outputBytes: 1000 } }] },
];
const section: RecapModule = { title: "Summary", key: "summary", kind: "prose", renderer: "prose_sections", enabled: true,
  placement: "body", always_include: true, inputs: { sources: {}, claim: "shared" }, prompt_snippet: "Summarize items.",
  id: "first", position: 0, edition_id: sample.id, version: 4, updated_at: "2026-01-01" };
let rows: RecapModule[];
let editions: Edition[];
beforeEach(() => {
  vi.resetAllMocks();
  editions = [sample];
  rows = [section, { ...section, title: "Gallery", key: "sample_gallery", id: "second", position: 1, kind: "images", renderer: "image_gallery",
    image_selector: { from: ["content_images"], max_total: 10, max_per_item: 1, mode: "gallery", dedupe: "url" } }];
  vi.mocked(http.get).mockImplementation(async (url, opts) => {
    if (url === base + "/types") return catalog;
    if (url === base + "/editions") return editions;
    if (url === editionPath + "/modules") return rows;
    if (url === base + "/revisions") return opts?.query?.cursor ? { revisions: [], next_cursor: null } :
      { revisions: [{ id: "rev", action: "update_module", module_id: "first", created_at: "2026-01-01" }], next_cursor: "earlier" };
    throw new Error("Unexpected GET");
  });
  vi.mocked(http.patch).mockImplementation(async (url, body) => {
    rows = rows.map(m => base + "/modules/" + m.id === url ? { ...m, ...(body as Partial<ModuleInput>), version: m.version + 1 } : m);
    return {};
  });
  vi.mocked(http.post).mockImplementation(async (url, body) => {
    if (url.endsWith("/reorder")) rows = (body as { ordered_ids: string[] }).ordered_ids.map((id, position) => ({ ...rows.find(r => r.id === id)!, position }));
    if (url.endsWith("/preview")) return { system_prompt: "Composed draft.", prompt_diff_vs_saved: "+ new instruction", modules: [{ key: "summary", matched_count: 2, sample_titles: ["Sample article"] }] };
    return {};
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function open() { render(<RecapSections onBack={vi.fn()} onClose={vi.fn()} feeds={[{ id: "sample-source", title: "Sample source", icon: "", url: "", category: "" }]} />); }
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function start() { open(); await screen.findByRole("button", { name: "Edit Summary" }); }
async function add(type: string) {
  await start();
  const select = screen.getByLabelText("Section type");
  fireEvent.change(select, { target: { value: (within(select).getByRole("option", { name: type }) as HTMLOptionElement).value } });
  click("Add section"); change("Section title", "Sample module"); change("Section key", "sample_module");
}

describe("Recap sections", () => {
  it("orders and toggles saved modules using their current version", async () => {
    await start();
    expect(button("Move Summary up")).toBeDisabled();
    click("Move Gallery up");
    await screen.findByRole("button", { name: "Move Gallery down" });
    await waitFor(() => expect(button("Move Gallery up")).toBeDisabled());
    expect(http.post).toHaveBeenCalledWith(editionPath + "/reorder", { ordered_ids: ["second", "first"] });
    fireEvent.click(screen.getByLabelText("Enable Summary"));
    await waitFor(() => expect(screen.getByLabelText("Enable Summary")).not.toBeChecked());
    expect(http.patch).toHaveBeenCalledWith(base + "/modules/first", { enabled: false, expected_version: 4 });
  });
  it("previews the unsaved binding and prompt, shows matches and clears a stale preview on edit", async () => {
    await start(); click("Edit Summary");
    fireEvent.click(screen.getByText("Input binding"));
    change("Binding for Sample source", "include"); change("Claim matched items", "exclusive"); change("Source placement", "research");
    fireEvent.click(screen.getByLabelText("attachment")); click("Add condition"); change("Value", "sample");
    change("Prompt snippet", "New instruction."); click("Preview draft");
    await screen.findByText("Composed draft.");
    expect(screen.getByText("+ new instruction")).toBeVisible();
    expect(screen.getByText(/2 matched/)).toBeVisible();
    const request = vi.mocked(http.post).mock.calls[0];
    expect(request[0]).toBe(editionPath + "/preview");
    expect(request[1]).toMatchObject({ draft: { modules: [{ prompt_snippet: "New instruction.", inputs: { claim: "exclusive", record_types: ["attachment"],
      filter: { field: "title", op: "contains", value: "sample" }, sources: { feed_ids: ["sample-source"], placement: "research" } } }, { key: "sample_gallery" }] } });
    expect(http.patch).not.toHaveBeenCalled();
    click("Reset to default"); expect(screen.queryByText("Composed draft.")).toBeNull(); click("Save section");
    await waitFor(() => expect(http.patch).toHaveBeenCalledWith(base + "/modules/first", expect.objectContaining({ expected_version: 4, prompt_snippet: null })));
  });
  it("validates image sources and caption placeholders before adding a catalog section", async () => {
    await add("Image gallery"); fireEvent.click(screen.getByLabelText("content images")); click("Save section");
    expect(screen.getByRole("alert")).toHaveTextContent("Select at least one image source");
    fireEvent.click(screen.getByLabelText("attachments")); change("Caption template", "{{unknown}}"); click("Save section");
    expect(screen.getByRole("alert")).toHaveTextContent("caption placeholders");
    expect(http.post).not.toHaveBeenCalled();
    change("Caption template", "{{alt}}"); change("Image layout", "thumbnails"); click("Save section");
    await waitFor(() => expect(http.post).toHaveBeenCalledWith(editionPath + "/modules", expect.objectContaining({ renderer: "image_thumbnails",
      image_selector: expect.objectContaining({ from: ["attachments"], mode: "thumbnails", caption_template: "{{alt}}" }) })));
  });
  it("preserves a draft after a stale write and reloads the saved version on request", async () => {
    vi.mocked(http.patch).mockRejectedValue(Object.assign(new Error(), { status: 409 }));
    await start(); click("Edit Summary"); change("Section title", "Unsaved title"); click("Save section");
    expect(await screen.findByRole("alert")).toHaveTextContent("changed elsewhere");
    expect(screen.getByLabelText("Section title")).toHaveValue("Unsaved title");
    click("Discard draft and reload"); await screen.findByRole("button", { name: "Edit Summary" });
  });
  it("paginates history and requires confirmation before rolling back", async () => {
    await start();
    expect(screen.getByRole("button", { name: "Version history", expanded: false }).className).toBe(screen.getByRole("button", { name: "Preview" }).className);
    click("Version history"); await screen.findByRole("button", { name: "Earlier revisions" });
    expect(screen.getByRole("button", { name: "Version history", expanded: true })).toBeVisible();
    click("Earlier revisions"); await waitFor(() => expect(http.get).toHaveBeenCalledWith(base + "/revisions", { query: { edition_id: "sample", cursor: "earlier" } }));
    click("Roll back"); expect(await screen.findByRole("alertdialog")).toBeVisible(); click("Cancel"); expect(http.post).not.toHaveBeenCalled();
    click("Roll back"); click("Confirm rollback");
    await waitFor(() => expect(http.post).toHaveBeenCalledWith(base + "/revisions/rev/rollback", {}));
  });
  it("edits edition delivery, schedule and window", async () => {
    await start(); click("Edit edition"); expect(screen.getByRole("heading", { name: "Edit edition" })).toBeVisible();
    change("Edition label", "Evening edition");
    change("Scheduled hour (0–23)", "18"); fireEvent.click(screen.getByLabelText("Monday")); fireEvent.click(screen.getByLabelText("Send edition by email"));
    fireEvent.click(screen.getByLabelText("Deduplicate against recent recaps"));
    change("Period mode", "since_last_run"); click("Save edition");
    await waitFor(() => expect(http.patch).toHaveBeenCalledWith(editionPath, {
      label: "Evening edition", schedule: { hour: 18, days: [1] }, email_enabled: true, period_mode: "since_last_run", deduplicate: false, expected_version: 3,
    }));
  });
  it("generates a test for the selected edition", async () => {
    await start();
    vi.mocked(http.post).mockResolvedValueOnce({results: [{status: "ok", isTest: true}]});
    click("Generate test recap");
    await screen.findByText("Test recap generated.");
    expect(http.post).toHaveBeenCalledWith("/api/digests/generate", {digestType: sample.key, force: true});
  });
  it("creates an edition from an empty list", async () => {
    editions = []; open(); await screen.findByText(/No editions yet/); click("New edition");
    expect(screen.getByRole("heading", { name: "New edition" })).toBeVisible();
    change("Edition label", "Daily edition"); change("Edition key", "daily"); click("Save edition");
    await waitFor(() => expect(http.post).toHaveBeenCalledWith(base + "/editions", expect.objectContaining({ key: "daily", enabled: false })));
  });
  it("validates symbols and edits the module watchlist", async () => {
    await add("Markets");
    expect(screen.getByLabelText("Section placement")).toHaveValue("after_body");
    change("Ticker symbol", "bad symbol"); click("Add symbol"); expect(screen.getByRole("alert")).toHaveTextContent("valid Yahoo");
    change("Ticker symbol", "test"); click("Add symbol"); change("Second timeframe", "ytd"); click("Save section");
    await waitFor(() => expect(http.post).toHaveBeenCalledWith(editionPath + "/modules", expect.objectContaining({
      widget_config: { tickers: [{ symbol: "TEST", type: "stock", label: "TEST" }], timeframe: "1d", timeframe2: "ytd" },
    })));
  });
  it("adds a location using a single geocoding lookup", async () => {
    const lookup = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ results: [{ name: "Sample city", latitude: 1, longitude: 2 }] }) });
    vi.stubGlobal("fetch", lookup); await add("Weather"); change("Find a location", "Sample city"); click("Add location");
    await screen.findByRole("button", { name: "Remove Sample city" }); change("Forecast days", "4"); click("Save section");
    expect(lookup).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(http.post).toHaveBeenCalledWith(editionPath + "/modules", expect.objectContaining({ widget_config: expect.objectContaining({
      forecastDays: 4, locations: [expect.objectContaining({ city: "Sample city", lat: 1, lon: 2 })],
    }) })));
  });
  it("distinguishes registered code and declarative custom sections", async () => {
    await add("Custom code · sample_code · list");
    expect(screen.getByText(/Version 2 · Operator overlay/)).toBeVisible(); expect(screen.getByText(/recap skips this section/)).toBeVisible();
    click("Cancel"); const select = screen.getByLabelText("Section type");
    fireEvent.change(select, { target: { value: (within(select).getByRole("option", { name: "Custom · list" }) as HTMLOptionElement).value } });
    click("Add section"); expect(screen.getByText("Custom", { exact: true })).toBeVisible();
    expect(screen.getByLabelText("Custom template")).toBeVisible();
  });
  it("keeps edition settings in Editions and module settings in Sections", async () => {
    const props = { feeds: [], onBack: vi.fn(), onClose: vi.fn() };
    const view = render(<RecapSections {...props} mode="editions"/>);
    expect(await screen.findByRole("button",{name:"Edit edition"})).toBeVisible();
    expect(screen.queryByRole("list",{name:"Ordered sections"})).toBeNull();
    view.rerender(<RecapSections {...props} mode="sections"/>);
    expect(await screen.findByRole("button",{name:"Edit Summary"})).toBeVisible();
    expect(screen.queryByRole("heading",{name:"Sections"})).toBeNull();
    expect(screen.queryByRole("button",{name:"New edition"})).toBeNull();
  });

  it("edits categorized pronunciation dictionary entries and rolls back dictionary revisions", async () => {
    vi.mocked(http.get).mockImplementation(async (url, opts) => {
      if (url === base + "/types") return catalog;
      if (url === base + "/editions") return editions;
      if (url === editionPath + "/modules") return rows;
      if (url === base + "/dictionary") {
        return { version: 2, entries: [{ token: "€", spoken: "euros", category: "currency" }] };
      }
      if (url === base + "/revisions") {
        expect(opts?.query?.dictionary).toBe("true");
        return {
          revisions: [{ id: "dict-rev", action: "dictionary", created_at: "2026-01-01" }],
          next_cursor: null,
        };
      }
      throw new Error("Unexpected GET " + url);
    });
    await start();
    click("Pronunciation dictionary");
    await screen.findByLabelText("Entry 1 token");
    click("Add pronunciation");
    change("Entry 2 category", "handle");
    change("Entry 2 token", "@studio_4");
    change("Entry 2 spoken form", "Studio Four");
    click("Save dictionary");
    await waitFor(() =>
      expect(http.patch).toHaveBeenCalledWith(base + "/dictionary", {
        expected_version: 2,
        entries: [
          { token: "€", spoken: "euros", category: "currency" },
          { token: "@studio_4", spoken: "Studio Four", category: "handle" },
        ],
      }),
    );
  });

  it("configures discussion hosts, voices, prompt, coverage and categorized edition pronunciations", async () => {
    editions = [
      {
        ...sample,
        audio: {
          formats: [
            {
              kind: "read_aloud",
              enabled: true,
              prompt: "",
              hosts: [{ name: "Narrator", role: "Reader", voice: "" }],
              section_order: [],
              coverage_target: 100,
            },
            {
              kind: "discussion",
              enabled: false,
              prompt: "",
              hosts: [],
              section_order: [],
              coverage_target: 100,
            },
          ],
          pronunciations: [],
        },
      },
    ];
    await start();
    click("Edit edition");
    fireEvent.click(screen.getByText("Podcast formats and pronunciation"));
    expect(screen.getByLabelText("Enable discussion")).not.toBeChecked();
    expect(screen.queryByLabelText("Host 1 name")).toBeNull();
    fireEvent.click(screen.getByLabelText("Enable discussion"));
    change("Discussion prompt", "Discuss reported items concisely.");
    change("Host 1 name", "Mara");
    change("Host 1 role", "Lead");
    change("Host 1 voice", "VoiceA");
    change("Host 2 name", "Devon");
    change("Host 2 role", "Analyze");
    change("Host 2 voice", "VoiceB");
    change("Coverage target (%)", "70");
    change("Discussion section order", "Highlights\nNotes");
    click("Add pronunciation");
    change("Entry 1 category", "term");
    change("Entry 1 token", "Lab7");
    change("Entry 1 spoken form", "Lab seven");
    click("Save edition");
    await waitFor(() =>
      expect(http.patch).toHaveBeenCalledWith(editionPath, {
        expected_version: 3,
        audio: {
          formats: [
            {
              kind: "read_aloud",
              enabled: true,
              prompt: "",
              hosts: [{ name: "Narrator", role: "Reader", voice: "" }],
              section_order: [],
              coverage_target: 100,
            },
            {
              kind: "discussion",
              enabled: true,
              prompt: "Discuss reported items concisely.",
              hosts: [
                { name: "Mara", role: "Lead", voice: "VoiceA" },
                { name: "Devon", role: "Analyze", voice: "VoiceB" },
              ],
              section_order: ["Highlights", "Notes"],
              coverage_target: 70,
            },
          ],
          pronunciations: [{ token: "Lab7", spoken: "Lab seven", category: "term" }],
        },
      }),
    );
  });
});
