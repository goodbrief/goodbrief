import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { AppRouteProvider, useRouteField } from "@/hooks/useAppRoute";
import { isSettingsPanel } from "@/lib/settingsNavigation";
const mocks=vi.hoisted(()=>({get:vi.fn()}));
vi.mock("@/lib/http",()=>({http:{get:mocks.get}}));
vi.mock("@/hooks/useAuth",()=>({useAuth:()=>({signOut:vi.fn()})}));
vi.mock("@/lib/firebase-auth",()=>({getCurrentUser:()=>null}));
vi.mock("@/lib/preferencesApi", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/preferencesApi")>(),
  fetchAISettingsPreferences: async () => ({}),
}));
vi.mock("../AppearanceSettings",()=>({default:({onBack,onClose}: Pick<React.ComponentProps<typeof SettingsSectionHeader>, "onBack" | "onClose">)=><section><SettingsSectionHeader title="Appearance" onBack={onBack} onClose={onClose}/><p>Appearance controls</p></section>}));
vi.mock("../ProfileSettings",()=>({default:({onBack,onClose}: Pick<React.ComponentProps<typeof SettingsSectionHeader>, "onBack" | "onClose">)=><section><SettingsSectionHeader title="Account & security" onBack={onBack} onClose={onClose}/><p>Profile controls</p></section>}));
import SettingsSectionHeader from "./SettingsSectionHeader";
import SettingsWorkspace from "./SettingsWorkspace";
function Host(){
  const [panel]=useRouteField("panel"), navigate=useNavigate();
  return <><button onClick={()=>navigate(-1)}>Browser back</button><button onClick={()=>navigate(1)}>Browser forward</button>{isSettingsPanel(panel)?<SettingsWorkspace panel={panel} feeds={[]} tags={[]} stories={[]} navOrder={[]} navHidden={[]} onFeedsChanged={vi.fn()} onArticlesChanged={vi.fn()} onNavigationChange={vi.fn()}/>:<p>Reading view</p>}</>;
}
const open=(url="/?panel=settings")=>render(<MemoryRouter initialEntries={[url]}><AppRouteProvider><Host/></AppRouteProvider></MemoryRouter>);
let desktop=true;
const mediaListeners=new Set<()=>void>();
beforeEach(()=>{
  vi.clearAllMocks();desktop=true;mediaListeners.clear();mocks.get.mockResolvedValue({is_admin:false});
  vi.spyOn(window,"matchMedia").mockImplementation(query=>({
    media:query,get matches(){return desktop;},onchange:null,
    addEventListener:(_event:string,listener:()=>void)=>mediaListeners.add(listener),
    removeEventListener:(_event:string,listener:()=>void)=>mediaListeners.delete(listener),
    addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:vi.fn(),
  } as unknown as MediaQueryList));
});
afterEach(()=>{cleanup();vi.restoreAllMocks();});
describe("In-page settings navigation",()=>{
  it("navigates sections, restores browser history and closes back to reading",async()=>{
    open();
    const nav=screen.getByRole("navigation",{name:"Settings sections"});
    fireEvent.click(within(nav).getByRole("button",{name:"Reading"}));
    expect(await screen.findByText("Appearance controls")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"Browser back"}));
    expect(await screen.findByText("Profile controls")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button",{name:"Browser forward"}));
    expect(await screen.findByText("Appearance controls")).toBeInTheDocument();
    fireEvent.click(within(nav).getByRole("button",{name:"Back to reading"}));
    expect(await screen.findByText("Reading view")).toBeInTheDocument();
  });
  it("opens mobile deep links directly with a return to all sections",async()=>{
    desktop=false;
    open("/?panel=appearance");
    await screen.findByText("Appearance controls");
    expect(screen.queryByRole("heading",{name:"Reading"})).toBeNull();
    expect(screen.queryByRole("button",{name:"Close settings"})).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("navigation",{name:"Settings sections"})).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"Back to settings"}));
    const nav=await screen.findByRole("navigation",{name:"Settings sections"});
    expect(screen.queryByText("Appearance controls")).toBeNull();
    fireEvent.click(within(nav).getByRole("button",{name:/Account & security/}));
    await screen.findByText("Profile controls");
    expect(screen.queryByRole("heading",{name:"Account & security"})).toBeNull();
    await waitFor(()=>expect(screen.queryByRole("button",{name:/Administration/})).toBeNull());
  });
  it("does not render the admin dashboard for a non-admin deep link",async()=>{
    open("/?panel=admin");
    expect(await screen.findByRole("alert")).toHaveTextContent("Administrator access is required");
    expect(screen.queryByRole("button",{name:"Administration"})).toBeNull();
    expect(screen.queryByRole("tablist",{name:"Administration pages"})).toBeNull();
  });
  it("opens Manage Stories with the shared Sources navigation and page chrome", async () => {
    open("/?panel=stories");
    expect(await screen.findByText("No stories yet")).toBeInTheDocument();
    const tabs = screen.getByRole("tablist", { name: "Sources & feeds pages" });
    const selected = within(tabs).getByRole("tab", { name: "Manage Stories", selected: true });
    expect(selected).toHaveAttribute("data-state", "active");
    expect(screen.getByRole("tabpanel", { name: "Manage Stories" })).toHaveAttribute("id", selected.getAttribute("aria-controls"));
    expect(within(tabs).getAllByRole("tab").map(tab => tab.textContent)).toEqual([
      "Manage sources", "Source processing", "Manage Stories", "Source health", "Import feeds", "Newsletter inbox", "Integrations",
    ]);
    expect(screen.queryByRole("heading", { name: "Sources & feeds" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Manage Stories" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("selects both Recaps tab rows from the URL and restores them with browser history", async () => {
    open("/?panel=recaps&sub=editions#schedules");
    const pages = screen.getByRole("tablist", { name: "Recaps pages" });
    const views = () => within(screen.getByRole("tablist", { name: "Recap settings" }));
    expect(within(pages).getByRole("tab", { name: "Editions", selected: true })).toBeInTheDocument();
    expect(views().getByRole("tab", { name: "Schedules", selected: true })).toBeInTheDocument();
    const audio = views().getByRole("tab", { name: "Audio" });
    fireEvent.keyDown(audio, { key: "Enter" });
    expect(screen.getByRole("tabpanel", { name: "Audio" })).toHaveAttribute("id", audio.getAttribute("aria-controls"));
    const sections = within(pages).getByRole("tab", { name: "Sections" });
    fireEvent.click(sections);
    fireEvent.click(sections); // Reselecting the page must not add a history entry.
    expect(views().getByRole("tab", { name: "Ordered sections", selected: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
    expect(views().getByRole("tab", { name: "Audio", selected: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
    expect(views().getByRole("tab", { name: "Schedules", selected: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Browser forward" }));
    expect(views().getByRole("tab", { name: "Audio", selected: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Browser forward" }));
    expect(views().getByRole("tab", { name: "Ordered sections", selected: true })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Recaps" })).toBeNull();
  });
  it.each(["", "#podcast-stt", "#youtube"])("uses the global podcast form for the processing page %s", async hash => {
    open("/?panel=sources&sub=processing" + hash);
    expect(await screen.findByText("Podcast Speech-to-Text", { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Processing settings" })).toBeNull();
  });
  it("uses the desktop settings root as a profile alias, without a duplicate overview catalog",async()=>{
    open();await screen.findByText("Profile controls");
    expect(screen.queryByRole("button",{name:"Overview"})).toBeNull();
    expect(screen.queryByText("Manage your account, reading experience and sources.")).toBeNull();
    const nav=screen.getByRole("navigation",{name:"Settings sections"});
    expect(within(nav).getByRole("button",{name:"Account & security"})).toHaveAttribute("aria-current","page");
    expect(screen.queryByRole("heading",{name:"Account & security"})).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
  it("shows all mobile sections first without mounting a hidden profile or duplicate menu",async()=>{
    desktop=false;open();
    expect(window.matchMedia).toHaveBeenCalledWith("(min-width: 1024px)");
    const nav=screen.getByRole("navigation",{name:"Settings sections"});
    expect(within(nav).getAllByRole("button")).toHaveLength(7);
    expect(within(nav).getByRole("button",{name:/Connections/})).toBeInTheDocument();
    expect(within(nav).getByRole("button",{name:/Recaps/})).toBeInTheDocument();
    expect(within(nav).getByRole("button",{name:/Sources & feeds/})).toBeInTheDocument();
    expect(screen.queryByText("Profile controls")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(within(nav).getByRole("button",{name:/Reading/}));
    await screen.findByText("Appearance controls");
    fireEvent.click(screen.getByRole("button",{name:"Browser back"}));
    await screen.findByRole("navigation",{name:"Settings sections"});
    expect(screen.queryByText("Appearance controls")).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"Browser forward"}));
    await screen.findByText("Appearance controls");
    fireEvent.click(screen.getByRole("button",{name:"Back to settings"}));
    await screen.findByRole("navigation",{name:"Settings sections"});
    fireEvent.click(screen.getByRole("button",{name:"Back to reading"}));
    await screen.findByText("Reading view");
  });
  it("uses the same role-checked sections on mobile and responds to the desktop breakpoint",async()=>{
    desktop=false;mocks.get.mockResolvedValue({is_admin:true});open();
    expect(await screen.findByRole("button",{name:/Administration/})).toBeInTheDocument();
    expect(screen.queryByText("Profile controls")).toBeNull();
    act(()=>{desktop=true;mediaListeners.forEach(listener=>listener());});
    await screen.findByText("Profile controls");
    const nav=screen.getByRole("navigation",{name:"Settings sections"});
    expect(within(nav).getByRole("button",{name:"Account & security"})).toHaveAttribute("aria-current","page");
    act(()=>{desktop=false;mediaListeners.forEach(listener=>listener());});
    expect(screen.queryByText("Profile controls")).toBeNull();
    expect(screen.getAllByRole("navigation",{name:"Settings sections"})).toHaveLength(1);
  });
});
