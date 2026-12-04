import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AppRouteProvider } from "@/hooks/useAppRoute";
import AISettings from "./AISettings";
import { fetchAISettingsDefaults, fetchAISettingsPreferences, saveUserPreferences } from "@/lib/preferencesApi";
import { http } from "@/lib/http";

vi.mock("@/lib/http", () => ({ http: { get: vi.fn(), post: vi.fn() } }));
vi.mock("@/lib/firebase-auth", () => ({ getIdToken: vi.fn(async () => "test-token") }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "test-user" } }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/XManager", () => ({ default: () => null }));
vi.mock("@/lib/api", () => ({ assertDigestRunSucceeded: vi.fn(),digestRunIsPending:(data: import("@/lib/api").DigestRunResponse) =>data?.results?.some((r) =>['queued','running'].includes(r.status)) }));
vi.mock("@/lib/preferencesApi", async original => ({
  ...await original<typeof import("@/lib/preferencesApi")>(), fetchAISettingsDefaults: vi.fn(), fetchAISettingsPreferences: vi.fn(), saveUserPreferences: vi.fn(),
}));

const savedTts = { provider: "xai" as const, voice: "ara", model: "saved-model", style: "saved-style" };
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchAISettingsDefaults).mockResolvedValue({ prompts: {}, models: {}, recapOutputLanguages: [], recapOutputLanguageDefault: "en" });
  vi.mocked(fetchAISettingsPreferences).mockResolvedValue({ tts: savedTts, api_keys: { xai: "test-only-key" } });
  vi.mocked(http.get).mockResolvedValue({ token: "existing-feed" });
  vi.mocked(saveUserPreferences).mockResolvedValue(undefined);
});
afterEach(cleanup);
function open(tab: string) {
  return render(<MemoryRouter initialEntries={[`/?panel=ai&aiTab=${tab}`]}><AppRouteProvider>
    <AISettings open onClose={vi.fn()} />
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
      gemini: marker, gemini_free_tier: true, brightdata: "", brightdata_zone: "",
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
    open('prompts');
    fireEvent.click(await screen.findByRole('button',{name:'Other Prompts'}));
    fireEvent.click(await screen.findByRole('button',{name:/Followed stories — Planning & reports/}));
    expect(await screen.findByText((_,node)=>node?.tagName==='P'&&!!node.textContent?.includes(expected))).toBeInTheDocument();
    expect(screen.getByText(/Never falls back to the free main key/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Manage API keys'}));
    expect(await screen.findByText(/search & followed stories/)).toBeInTheDocument();
    expect(saveUserPreferences).not.toHaveBeenCalled();
  });
  it("puts guidance next to controls, without the separate overview box", async () => {
    open("prompts");
    fireEvent.click(await screen.findByRole("button", { name: "Other Prompts" }));
    const planning = await screen.findByRole("button", { name: /Followed stories — Planning & reports/ });
    expect(screen.queryByText("Followed stories: three model roles")).toBeNull();
    expect(screen.queryByText(/Default for all stories/)).toBeNull();
    fireEvent.click(planning);
    expect(await screen.findByText(/Default for all stories/)).toBeInTheDocument();
    expect(screen.getByText(/Sets report style and depth/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Followed stories — Web research & chart lookups/ }));
    expect(await screen.findByText(/Guides report research/)).toBeInTheDocument();
    expect(screen.queryByText(/Sets report style and depth/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Article & story chat — Discuss & Edit/ }));
    expect(await screen.findByText(/Story edits always require your confirmation/)).toBeInTheDocument();
    expect(saveUserPreferences).not.toHaveBeenCalled();
  });
});

describe("Audio tab integration", () => {
  it("opens from a durable URL and preserves drafts across tab changes and saves", async () => {
    open("audio");
    expect(await screen.findByLabelText("Voice ID")).toHaveValue("ara");
    await screen.findByLabelText("Private podcast subscription URL");
    expect(saveUserPreferences).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Voice ID"), { target: { value: "eve" } });
    fireEvent.click(screen.getByRole("button", { name: "Schedules" }));
    await waitFor(() => expect(screen.queryByLabelText("Voice ID")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Audio" }));
    expect(await screen.findByLabelText("Voice ID")).toHaveValue("eve");
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(saveUserPreferences).toHaveBeenCalledWith(expect.objectContaining({
      tts: { ...savedTts, voice: "eve" },
    })));
    expect(http.post).not.toHaveBeenCalled();
  });

  it("removes narration from API Keys and the private feed from Recaps", async () => {
    open("keys");
    await screen.findByText("Podcast Speech-to-Text");
    expect(screen.queryByText("Generated recap text-to-speech")).toBeNull();
    expect(http.get).not.toHaveBeenCalledWith("/api/podcast/token");
    fireEvent.click(screen.getByRole("button", { name: "Recaps" }));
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
    fireEvent.click(screen.getByRole("button", { name: "Schedules" }));
    fireEvent.click(screen.getByRole("button", { name: "Recaps" }));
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
