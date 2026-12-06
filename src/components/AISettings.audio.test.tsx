import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AppRouteProvider } from "@/hooks/useAppRoute";
import SettingsWorkspace from "./settings/SettingsWorkspace";
import { useRouteField } from "@/hooks/useAppRoute";
import { isSettingsPanel } from "@/lib/settingsNavigation";
import { fetchUserPreferences, fetchAISettingsDefaults, fetchAISettingsPreferences, saveUserPreferences } from "@/lib/preferencesApi";
import { http } from "@/lib/http";
import type { Feed } from "@/types/rss";

vi.mock("@/lib/profileApi", () => ({fetchProfile: async () => ({preferences: await fetchUserPreferences()})}));
vi.mock("@/lib/http", () => ({ http: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));
vi.mock("@/lib/firebase-auth", () => ({ getIdToken: vi.fn(async () => "test-token") }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "test-user" } }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/api", () => ({ assertDigestRunSucceeded: vi.fn(),digestRunIsPending:(data: import("@/lib/api").DigestRunResponse) =>data?.results?.some((r) =>['queued','running'].includes(r.status)) }));
vi.mock("@/lib/preferencesApi", async original => ({
  ...await original<typeof import("@/lib/preferencesApi")>(), fetchUserPreferences: vi.fn(), fetchAISettingsDefaults: vi.fn(), fetchAISettingsPreferences: vi.fn(), saveUserPreferences: vi.fn(),
}));

// Mount the real preference pages immediately in unit tests. Browser checks cover lazy chunk loading.
beforeAll(async () => { await import("./settings/preferences/PreferencesPage"); });

const savedTts = { provider: "xai" as const, voice: "ara", model: "saved-model", style: "saved-style" };
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchAISettingsDefaults).mockResolvedValue({ prompts: {}, models: {}, recapOutputLanguages: [], recapOutputLanguageDefault: "en" });
  vi.mocked(fetchAISettingsPreferences).mockResolvedValue({ tts: savedTts, api_keys: { xai: "test-only-key" } });
  vi.mocked(fetchUserPreferences).mockImplementation(() => fetchAISettingsPreferences());
  vi.mocked(http.get).mockImplementation(async path => path.startsWith("/api/recap-modules/") ? [] : path === "/api/auth/me" ? {is_admin:false} : {token:"existing-feed"});
  vi.mocked(saveUserPreferences).mockResolvedValue(undefined);
});
afterEach(cleanup);
function Host({ feeds = [] }: { feeds?: Feed[] }) {
  const [panel] = useRouteField("panel");
  return isSettingsPanel(panel) && <SettingsWorkspace panel={panel} feeds={feeds} tags={[]} stories={[]} navOrder={[]} navHidden={[]}
    onFeedsChanged={vi.fn()} onArticlesChanged={vi.fn()} onNavigationChange={vi.fn()}/>;
}
function open(tab: string) {
  return render(<MemoryRouter initialEntries={[`/?panel=ai&aiTab=${tab}`]}><AppRouteProvider>
    <Host />
  </AppRouteProvider></MemoryRouter>);
}

describe("API Keys settings", () => {
  it("sends explicit clears for a removed Bright Data key and zone and omits untouched blanks", async () => {
    const marker = "Saved key (replace or clear)";
    vi.mocked(fetchAISettingsPreferences).mockResolvedValue({
      api_keys: { gemini: marker, brightdata: marker, brightdata_zone: "test-zone" },
    });
    open("keys");
    const input = await screen.findByPlaceholderText("Your Bright Data API key");
    expect(input).toHaveValue(marker);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(saveUserPreferences).toHaveBeenCalledOnce());
    const { api_keys } = vi.mocked(saveUserPreferences).mock.calls[0][0];
    expect(JSON.parse(JSON.stringify(api_keys))).toEqual({
      brightdata: "", brightdata_zone: "",
    });
  });
});

describe("Story settings guidance", () => {
  it.each([
    [{gemini:'masked',gemini_free_tier:true,gemini_grounding:'masked-paid'},'Key route: Paid Gemini key'],
    [{gemini:'masked',gemini_free_tier:false},'Key route: Main Gemini key (marked non-free-tier)'],
    [{gemini:'masked',gemini_free_tier:true},'No paid-capable Gemini key configured'],
  ])('shows the actual native Gemini story key policy beside its model',async(api_keys,expected)=>{
    vi.mocked(fetchAISettingsPreferences).mockResolvedValue({api_keys});
    open('');
    fireEvent.click(await screen.findByRole('button',{name:/Followed stories — Planning & reports/}));
    expect(await screen.findByText((_,node)=>node?.tagName==='P'&&!!node.textContent?.includes(expected))).toBeInTheDocument();
    expect(screen.getByText(/Never falls back to the free main key/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link',{name:'Manage API keys'}));
    expect(await screen.findByText(/search & followed stories/)).toBeInTheDocument();
    expect(saveUserPreferences).not.toHaveBeenCalled();
  });
  it("puts guidance next to controls, without the separate overview box", async () => {
    open("prompts");

    const planning = await screen.findByRole("button", { name: /Followed stories — Planning & reports/ });
    expect(screen.queryByText("Followed stories: three model roles")).toBeNull();
    expect(screen.queryByText(/Default for all stories/)).toBeNull();
    fireEvent.click(planning);
    expect(screen.getByRole("link",{name:"Choose feature model"})).toBeInTheDocument();
    expect(screen.getByText(/Sets report style and depth/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Followed stories — Web research & chart lookups/ }));
    expect(await screen.findByText(/Guides report research/)).toBeInTheDocument();
    expect(screen.queryByText(/Sets report style and depth/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Article & story chat — Discuss & Edit/ }));
    expect(screen.getByRole("link",{name:"Choose feature model"})).toBeInTheDocument();
    expect(saveUserPreferences).not.toHaveBeenCalled();
  });
});

describe("Audio tab integration", () => {
  it("opens from a durable URL and saves only the audio group", async () => {
    open("audio");
    expect(await screen.findByLabelText("Voice ID")).toHaveValue("ara");
    await screen.findByLabelText("Private podcast subscription URL");
    expect(saveUserPreferences).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Voice ID"), { target: { value: "eve" } });
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Schedules" }), { button: 0 });
    await screen.findByText("How scheduling works");
    expect(screen.getByLabelText("Voice ID")).not.toBeVisible();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Audio" }), { button: 0 });
    expect(await screen.findByLabelText("Voice ID")).toHaveValue("eve");

    fireEvent.click(screen.getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(saveUserPreferences).toHaveBeenCalledWith({ tts: { ...savedTts, voice: "eve" } }));
    expect(http.post).not.toHaveBeenCalled();
  });

  it("removes narration from API Keys and the private feed from Recaps", async () => {
    open("keys");
    await screen.findByText("Key coverage");
    expect(screen.queryByText("Podcast Speech-to-Text")).toBeNull();
    expect(screen.queryByText("Generated recap text-to-speech")).toBeNull();
    expect(http.get).not.toHaveBeenCalledWith("/api/podcast/token");
    cleanup(); open("recaps");
    await screen.findByText("🎙️ Podcast Episode Briefs");
    expect(screen.queryByText("Personal Audio Recap Feed")).toBeNull();
    expect(http.get).not.toHaveBeenCalledWith("/api/podcast/token");
  });
});

describe("Recap novelty settings", () => {
  it("clearly identifies manual generation as a test, with no schedule update",async()=>{
    vi.mocked(http.post).mockResolvedValue({results:[{status:"ok",isTest:true}]});
    open("recaps");
    fireEvent.click(await screen.findByRole("button",{name:"Generate test for ☀️ Morning Briefing"}));
    await waitFor(()=>expect(http.post).toHaveBeenCalledWith("/api/digests/generate",{digestType:"morning",force:true}));
    expect(saveUserPreferences).not.toHaveBeenCalled();
  });
  it("defaults off without autosaving and describes the comparison where it is controlled", async () => {
    open("recaps");
    fireEvent.click(await screen.findByRole("button", { name: "☀️ Morning Briefing settings" }));
    const toggle = screen.getByRole("switch", { name: "Skip news already covered" });
    expect(toggle).not.toBeChecked();
    expect(screen.getByText(/Compare with your two latest morning\/evening recaps/)).toBeInTheDocument();
    expect(saveUserPreferences).not.toHaveBeenCalled();
  });
  it("loads saved choices, preserves the existing coverage mode, and saves morning/evening independently", async () => {
    vi.mocked(fetchAISettingsPreferences).mockResolvedValue({ recaps: {
      morning: { enabled: true, deduplicate: true, periodMode: "since_last_run", customPrompt: "Keep my format" },
      evening: { enabled: true, deduplicate: false },
    } });
    open("recaps");
    fireEvent.click(await screen.findByRole("button", { name: "☀️ Morning Briefing settings" }));
    expect(screen.getByRole("switch", { name: "Skip news already covered" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "🌙 Evening Recap settings" }));
    const evening = screen.getByRole("switch", { name: "Skip news already covered" });
    expect(evening).not.toBeChecked();
    fireEvent.click(evening);

    expect(screen.getByRole("switch", { name: "Skip news already covered" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(saveUserPreferences).toHaveBeenCalledWith(expect.objectContaining({ recaps: expect.objectContaining({
      morning: expect.objectContaining({ deduplicate: true, periodMode: "since_last_run", customPrompt: "Keep my format" }),
      evening: expect.objectContaining({ deduplicate: true }),
    }) })));
  });
  it("can turn an existing opt-in off without changing the other recap", async () => {
    vi.mocked(fetchAISettingsPreferences).mockResolvedValue({ recaps: {
      morning: { enabled: true, deduplicate: true }, evening: { enabled: true, deduplicate: true },
    } });
    open("recaps");
    fireEvent.click(await screen.findByRole("button", { name: "☀️ Morning Briefing settings" }));
    fireEvent.click(screen.getByRole("switch", { name: "Skip news already covered" }));
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(saveUserPreferences).toHaveBeenCalledWith(expect.objectContaining({ recaps: expect.objectContaining({
      morning: expect.objectContaining({ deduplicate: false }), evening: expect.objectContaining({ deduplicate: true }),
    }) })));
  });
});

describe("Settings write ownership", () => {
  function visit(search: string) {
    return render(<MemoryRouter initialEntries={[search]}><AppRouteProvider><Host/></AppRouteProvider></MemoryRouter>);
  }
  it("edits the custom X recap selection alongside the source gates", async () => {
    const feeds: Feed[] = [{ id: "sample", title: "Sample source", url: "", category: "", icon: "", feedType: "x" }];
    render(<MemoryRouter initialEntries={["/?panel=recaps&sub=editions"]}><AppRouteProvider>
      <Host feeds={feeds} />
    </AppRouteProvider></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Custom" }));
    fireEvent.click(screen.getByRole("switch", { name: "Sample source" }));
    expect(screen.getByRole("link", { name: "Manage X sources" })).toHaveAttribute("href", "/?panel=sources&sub=manage&kind=x");
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(saveUserPreferences).toHaveBeenCalledWith({
      recap_source_filters: expect.objectContaining({ include_x: "custom", x_recap_feed_ids: ["sample"] }),
    }));
  });
  it("saves Top Stories without sending models or prompts", async () => {
    visit("/?panel=reading&sub=top-stories");
    fireEvent.click(await screen.findByRole("switch",{name:"Enable Top Stories"}));
    fireEvent.click(screen.getByRole("button",{name:"Save Changes"}));
    await waitFor(() => expect(saveUserPreferences).toHaveBeenCalledWith({top_stories_enabled:true}));
  });
  it("edits a prompt without submitting its model or credentials", async () => {
    open("prompts");
    fireEvent.click(await screen.findByRole("button",{name:/Followed stories — Planning & reports/}));
    fireEvent.change(screen.getByRole("textbox"),{target:{value:"Describe the selected evidence."}});
    fireEvent.click(screen.getByRole("button",{name:"Save Changes"}));
    await waitFor(() => expect(saveUserPreferences).toHaveBeenCalledWith({custom_prompts:{story_summary:"Describe the selected evidence."}}));
  });
  it("keeps the episode prompt and enabled flag when changing email delivery", async () => {
    vi.mocked(fetchAISettingsPreferences).mockResolvedValue({podcast_episode_recap:{enabled:false,customPrompt:"Sample prompt",emailEnabled:true}});
    visit("/?panel=delivery&sub=recap-email");
    fireEvent.click(await screen.findByRole("switch",{name:"Podcast Episode Briefs"}));
    fireEvent.click(screen.getByRole("button",{name:"Save Changes"}));
    await waitFor(() => expect(saveUserPreferences).toHaveBeenCalledWith({podcast_episode_recap:{enabled:false,customPrompt:"Sample prompt",emailEnabled:false}}));
  });
  it("uses the edition version for a migrated edition email", async () => {
    const edition = {id:"sample",label:"Sample edition",version:4,email_enabled:false};
    vi.mocked(http.get).mockImplementation(async path => path.endsWith("/editions") ? [edition] : {is_admin:false});
    visit("/?panel=delivery&sub=recap-email");
    fireEvent.click(await screen.findByRole("switch",{name:"Sample edition"}));
    await waitFor(() => expect(http.patch).toHaveBeenCalledWith("/api/recap-modules/editions/sample",{email_enabled:true,expected_version:4}));
    expect(saveUserPreferences).not.toHaveBeenCalled();
  });
});
