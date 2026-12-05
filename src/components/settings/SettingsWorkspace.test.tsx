import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { AppRouteProvider, useRouteField } from "@/hooks/useAppRoute";
import { isSettingsPanel } from "@/lib/settingsNavigation";
const mocks=vi.hoisted(()=>({get:vi.fn()}));
vi.mock("@/lib/http",()=>({http:{get:mocks.get}}));
vi.mock("@/hooks/useAuth",()=>({useAuth:()=>({signOut:vi.fn()})}));
vi.mock("../AppearanceSettings",()=>({default:({onBack,onClose}: Pick<React.ComponentProps<typeof SettingsSectionHeader>, "onBack" | "onClose">)=><section><SettingsSectionHeader title="Appearance" onBack={onBack} onClose={onClose}/><p>Appearance controls</p></section>}));
vi.mock("../ProfileSettings",()=>({default:({onBack,onClose}: Pick<React.ComponentProps<typeof SettingsSectionHeader>, "onBack" | "onClose">)=><section><SettingsSectionHeader title="Profile & security" onBack={onBack} onClose={onClose}/><p>Profile controls</p></section>}));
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
    fireEvent.click(within(nav).getByRole("button",{name:"Appearance"}));
    expect(await screen.findByText("Appearance controls")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"Browser back"}));
    expect(await screen.findByText("Profile controls")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button",{name:"Browser forward"}));
    expect(await screen.findByText("Appearance controls")).toBeInTheDocument();
    fireEvent.click(within(nav).getByRole("button",{name:"Back to reading"}));
    expect(await screen.findByText("Reading view")).toBeInTheDocument();
  });
  it("opens mobile deep links directly, with one heading and a return to all sections",async()=>{
    desktop=false;
    open("/?panel=appearance");
    await screen.findByText("Appearance controls");
    expect(screen.getAllByRole("heading",{name:"Appearance"})).toHaveLength(1);
    expect(screen.queryByRole("button",{name:"Close settings"})).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("navigation",{name:"Settings sections"})).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"Back to settings"}));
    const nav=await screen.findByRole("navigation",{name:"Settings sections"});
    expect(screen.queryByText("Appearance controls")).toBeNull();
    fireEvent.click(within(nav).getByRole("button",{name:/Profile & security/}));
    await screen.findByText("Profile controls");
    expect(screen.getAllByRole("heading",{name:"Profile & security"})).toHaveLength(1);
    await waitFor(()=>expect(screen.queryByRole("button",{name:/Administration/})).toBeNull());
  });
  it("does not render the admin dashboard for a non-admin deep link",async()=>{
    open("/?panel=admin");
    expect(await screen.findByRole("alert")).toHaveTextContent("Administrator access is required");
    expect(screen.queryByRole("button",{name:"Administration"})).toBeNull();
  });
  it("uses the desktop settings root as a profile alias, without a duplicate overview catalog",async()=>{
    open();await screen.findByText("Profile controls");
    expect(screen.queryByRole("button",{name:"Overview"})).toBeNull();
    expect(screen.queryByText("Manage your account, reading experience and sources.")).toBeNull();
    const nav=screen.getByRole("navigation",{name:"Settings sections"});
    expect(within(nav).getByRole("button",{name:"Profile & security"})).toHaveAttribute("aria-current","page");
    expect(screen.getAllByRole("heading",{name:"Profile & security"})).toHaveLength(1);
    expect(screen.queryByRole("combobox")).toBeNull();
  });
  it("shows all mobile sections first without mounting a hidden profile or duplicate menu",async()=>{
    desktop=false;open();
    expect(window.matchMedia).toHaveBeenCalledWith("(min-width: 1024px)");
    const nav=screen.getByRole("navigation",{name:"Settings sections"});
    expect(within(nav).getAllByRole("button")).toHaveLength(11);
    expect(within(nav).getByRole("button",{name:/AI connections/})).toBeInTheDocument();
    expect(within(nav).getByRole("button",{name:/Recap sections/})).toBeInTheDocument();
    expect(within(nav).getByRole("button",{name:/Source Health/})).toBeInTheDocument();
    expect(screen.queryByText("Profile controls")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(within(nav).getByRole("button",{name:/Appearance/}));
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
    expect(within(nav).getByRole("button",{name:"Profile & security"})).toHaveAttribute("aria-current","page");
    act(()=>{desktop=false;mediaListeners.forEach(listener=>listener());});
    expect(screen.queryByText("Profile controls")).toBeNull();
    expect(screen.getAllByRole("navigation",{name:"Settings sections"})).toHaveLength(1);
  });
});
