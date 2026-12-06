import { useLocation, useNavigate } from "react-router-dom";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowLeft, Bot, ChevronRight, LayoutList, Mail, Palette, Plug, Rss, ShieldAlert, User, type LucideIcon } from "lucide-react";
import { useRouteField } from "@/hooks/useAppRoute";
import { useAuth } from "@/hooks/useAuth";
import { http } from "@/lib/http";
import type { Feed, Tag as ArticleTag } from "@/types/rss";
import type { Story } from "@/types/stories";
import { settingsPages, settingsDestination, type Category, type SettingsPanel } from "@/lib/settingsNavigation";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SettingsPagePresentation } from "./SettingsSurface";

const Profile = lazy(() => import("../ProfileSettings"));
const Appearance = lazy(() => import("../AppearanceSettings"));
const Preferences = lazy(() => import("./preferences/PreferencesPage"));
const Editions = lazy(() => import("./preferences/PreferencesPage").then(m => ({ default: m.EditionPages })));
const Managers = lazy(() => import("./SourceManagers"));
const StoryManager = lazy(() => import("../StoryManager"));
const XImport = lazy(() => import("../XImportFollowing"));
const Weather = lazy(() => import("../WeatherWidget"));
const Watchlist = lazy(() => import("../MarketWidget"));
const RecapSections = lazy(() => import("./recap/RecapSections"));
const Health = lazy(() => import("../SourceHealth"));
const Connections = lazy(() => import("../McpSettings"));
const Tags = lazy(() => import("../TagManager"));
const Integrations = lazy(() => import("../IntegrationsSettings"));
const Newsletters = lazy(() => import("../NewsletterSettings"));
const ImportFeeds = lazy(() => import("../FeedImporter"));
const Navigation = lazy(() => import("../NavCustomizer"));
const Admin = lazy(() => import("../AdminErrorDashboard"));

const settingsSections: { id: Category; label: string; description: string; icon: LucideIcon }[] = [
  { id: "recaps", label: "Recaps", description: "Editions, sections, schedules and audio", icon: LayoutList },
  { id: "sources", label: "Sources & feeds", description: "Sources, processing, monitoring and health", icon: Rss },
  { id: "connections", label: "Connections", description: "AI assistants, provider keys and X authorization", icon: Plug },
  { id: "delivery", label: "Notifications & delivery", description: "Recap emails and source reviews", icon: Mail },
  { id: "reading", label: "Reading", description: "Appearance, navigation, tags and Top Stories", icon: Palette },
  { id: "account", label: "Account & security", description: "Profile, time zone and sign-in security", icon: User },
  { id: "models", label: "Models & advanced", description: "Feature models, prompts, fallbacks and budgets", icon: Bot },
  { id: "admin", label: "Administration", description: "Access, incidents and service health", icon: ShieldAlert },
];

const tabPanelClassName = "mt-0 min-h-0 flex-1 flex-col data-[state=active]:flex";
const revealTab = (tab: HTMLButtonElement | null) => tab?.scrollIntoView?.({ block: "nearest", inline: "nearest" });

type Props = {
  panel: SettingsPanel; feeds: Feed[]; tags: ArticleTag[]; stories: Story[];
  onFeedsChanged: () => void; onArticlesChanged: () => void;
  navOrder: string[]; navHidden: string[];
  onNavigationChange: (order: string[], hidden: string[]) => Promise<void>;
};
export default function SettingsWorkspace({ panel, feeds, tags, stories, onFeedsChanged, onArticlesChanged, navOrder, navHidden, onNavigationChange }: Props) {
  const [, setPanel] = useRouteField("panel");
  const location = useLocation(), navigate = useNavigate();
  const [sub] = useRouteField("sub"), [control] = useRouteField("control");
  const body = useRef<HTMLDivElement>(null);
  // Lazy editors and conditionally expanded fields can mount after the address changes.
  useEffect(() => {
    const target = control || location.hash.slice(1);
    const root = body.current;
    if (!root || !target) return;
    function scroll() {
      const node = document.getElementById(target) ?? (target === "delete-account-email" ? document.getElementById("delete-account") : null);
      if (!node || !root?.contains(node)) return false;
      node.scrollIntoView?.({ block: "center" });
      return true;
    }
    if (scroll()) return;
    const observer = new MutationObserver(() => { if (scroll()) observer.disconnect(); });
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [control, location.hash, location.key]);
  const { signOut } = useAuth();
  const [admin, setAdmin] = useState<boolean | null>(null);
  // Match the desktop rail's lg breakpoint. Do not mount a hidden profile form
  // on the mobile section index (or briefly fetch its private settings).
  const [desktop, setDesktop] = useState(() => window.matchMedia("(min-width: 1024px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const update = () => setDesktop(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    let active = true;
    void http.get<{ is_admin?: boolean }>("/api/auth/me").then(me => { if (active) setAdmin(me.is_admin === true); }).catch(() => { if (active) setAdmin(false); });
    return () => { active = false; };
  }, []);
  const close = () => setPanel(null);
  const back = () => setPanel("settings");
  const changed = () => { onFeedsChanged(); onArticlesChanged(); };
  const sections = settingsSections.filter(s => s.id !== "admin" || admin);
  const activePanel = panel === "settings" ? "account" : panel;
  const activeSection = settingsSections.find(s => s.id === activePanel)!;
  if (!desktop && panel === "settings") return <div className="flex min-h-0 flex-1 flex-col pb-[env(safe-area-inset-bottom,0px)]" aria-label="Settings workspace">
    <div className="shrink-0 border-b border-border px-4 py-2">
      <button onClick={close} className="flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" />Back to reading</button>
    </div>
    <nav aria-label="Settings sections" className="min-h-0 flex-1 overflow-y-auto px-4">
      {sections.map(({ id, label, description, icon: Icon }) => <button key={id} onClick={() => setPanel(id)} className="flex min-h-16 w-full items-center gap-3 border-b border-border py-4 text-left hover:bg-secondary/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary focus-visible:-outline-offset-2">
        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{label}</span><span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{description}</span></span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>)}
    </nav>
  </div>;
  const pages = settingsPages[activePanel];
  const section = Object.prototype.hasOwnProperty.call(pages, sub) ? sub : Object.keys(pages)[0];
  const hash = location.hash;
  const recapPages = section === "editions"
    ? { "": "Edition settings", "#schedules": "Schedules", "#audio": "Audio" }
    : { "": "Ordered sections", "#weather": "Weather locations", "#watchlist": "Market watchlist" };
  const recapPage = Object.prototype.hasOwnProperty.call(recapPages, hash) ? hash : "";
  const showSections = () => navigate(settingsDestination(location.search, "recaps", "sections"));
  const form = (page: React.ComponentProps<typeof Preferences>["page"]) =>
    <Preferences key={page} page={page} feeds={feeds} stories={stories} onClose={close} onBack={back} />;
  let content;
  switch (activePanel) {
    case "recaps":
      if (section === "editions") content = <Editions page={recapPage === "#audio" ? "audio" : recapPage === "#schedules" ? "schedules" : "editions"} feeds={feeds} stories={stories} onClose={close} onBack={back} />;
      else if (recapPage === "#weather") content = <Weather editor expanded={false} onToggle={showSections} />;
      else if (recapPage === "#watchlist") content = <Watchlist editor expanded={false} onToggle={showSections} onCloseEditor={showSections} feeds={feeds} onFeedsChanged={changed} />;
      else content = <div className="min-h-0 flex-1 overflow-y-auto"><RecapSections mode="sections" feeds={feeds} onBack={back} onClose={close} />{form("legacy-widgets")}</div>;
      break;
    case "sources":
      switch (section) {
        case "processing": content = form("processing"); break;
        case "monitoring": content = <StoryManager stories={stories} onStoriesChanged={onFeedsChanged} />; break;
        case "health": content = <Health section="health" onClose={close} onBack={back} onChanged={onFeedsChanged} />; break;
        case "import": content = <ImportFeeds onClose={close} onBack={back} onFeedsChanged={changed} />; break;
        case "newsletter-inbox": content = <Newsletters open onClose={close} onBack={back} />; break;
        case "integrations": content = <Integrations open onClose={close} onBack={back} feeds={feeds} />; break;
        default: content = <Managers feeds={feeds} onChange={onFeedsChanged} onArticlesChanged={onArticlesChanged} />;
      }
      break;
    case "connections":
      if (section === "provider-keys") content = hash === "#newsletter" ? <Newsletters credential open onClose={close} onBack={back} /> : form("provider-keys");
      else if (section === "x") content = <XImport open onOpenChange={open => { if (!open) back(); }} onImported={changed} />;
      else content = <Connections open onClose={close} onBack={back} />;
      break;
    case "delivery": content = section === "recap-email" ? form("email") : <Health section="source-review" onClose={close} onBack={back} onChanged={onFeedsChanged} />; break;
    case "reading":
      if (section === "navigation") content = <Navigation open onClose={close} onBack={back} order={navOrder} hidden={navHidden} onChange={onNavigationChange} />;
      else if (section === "tags") content = <Tags open onOpenChange={open => { if (!open) close(); }} onBack={back} tags={tags} onTagsChanged={onFeedsChanged} />;
      else if (section === "top-stories") content = form("top-stories");
      else content = <Appearance open onClose={close} onBack={back} />;
      break;
    case "models": content = form(section === "prompts" || section === "fallbacks" || section === "budgets" ? section : "features"); break;
    case "account": content = <Profile section={section} open onClose={close} onBack={back} onAccountDeleted={signOut} />; break;
    case "admin": content = admin === null ? <p className="p-6 text-sm" role="status">Checking access…</p> : admin ? <Admin section={section} open onClose={close} onBack={back} /> : <p className="p-6 text-sm" role="alert">Administrator access is required.</p>; break;
  }
  const canShowPages = activePanel !== "admin" || admin;
  const pageBody = <SettingsPagePresentation><div ref={body} className="flex min-h-0 min-w-0 flex-1 flex-col"><Suspense fallback={<p role="status" className="p-6 text-sm text-muted-foreground">Loading settings…</p>}>{content}</Suspense></div></SettingsPagePresentation>;
  return <div className="flex min-h-0 flex-1 flex-col pb-[env(safe-area-inset-bottom,0px)] lg:flex-row" aria-label="Settings workspace">
    {desktop && <nav aria-label="Settings sections" className="w-52 shrink-0 overflow-y-auto border-r border-border px-3 py-4">
      <button onClick={close} className="mb-4 flex w-full items-center gap-2 px-2 py-2 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" />Back to reading</button>
      {sections.map(s => <button key={s.id} onClick={() => setPanel(s.id)} aria-current={activePanel === s.id ? "page" : undefined} className={`mb-1 block w-full rounded-md px-3 py-2 text-left text-sm transition-colors ${activePanel === s.id ? "bg-secondary font-medium text-foreground" : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground"}`}>{s.label}</button>)}
    </nav>}
    <Tabs value={section} activationMode="manual" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {(!desktop || canShowPages) && <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2">
        {!desktop && <button onClick={back} aria-label="Back to settings" className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary"><ArrowLeft className="h-4 w-4" /></button>}
        {canShowPages && <TabsList key={activePanel} aria-label={activeSection.label + " pages"}>
          {Object.entries(pages).map(([id, label]) => <TabsTrigger key={id} value={id} ref={id === section ? revealTab : undefined}
            onClick={() => { if (id !== section) navigate(settingsDestination(location.search, activePanel, id)); }}>{label}</TabsTrigger>)}
        </TabsList>}
      </div>}
      {canShowPages ? Object.keys(pages).map(id => <TabsContent key={activePanel + "/" + id} value={id} className={tabPanelClassName}>
        {activePanel === "recaps" ? <Tabs value={recapPage} onValueChange={anchor => navigate(settingsDestination(location.search, "recaps", section, anchor))} activationMode="manual" className="flex min-h-0 flex-1 flex-col">
          <div className="shrink-0 border-b border-border px-4 py-2">
            <TabsList aria-label="Recap settings">
              {Object.entries(recapPages).map(([anchor, label]) => <TabsTrigger key={anchor} value={anchor} ref={anchor === recapPage ? revealTab : undefined}>{label}</TabsTrigger>)}
            </TabsList>
          </div>
          {/* Keep the selected panel mounted as its value changes so edition drafts survive tab switches. */}
          <TabsContent value={recapPage} className={tabPanelClassName}>{pageBody}</TabsContent>
          {Object.keys(recapPages).filter(anchor => anchor !== recapPage).map(anchor => <TabsContent key={anchor} value={anchor} />)}
        </Tabs> : pageBody}
      </TabsContent>) : pageBody}
    </Tabs>
  </div>;
}
