import { lazy, Suspense, useEffect, useState } from "react";
import { ArrowLeft, Bot, ChevronRight, LayoutList, Mail, Palette, Plug, Rss, ShieldAlert, Tag, Upload, User, type LucideIcon } from "lucide-react";
import { useRouteField } from "@/hooks/useAppRoute";
import { useAuth } from "@/hooks/useAuth";
import { http } from "@/lib/http";
import type { Feed, Tag as ArticleTag } from "@/types/rss";
import type { Story } from "@/types/stories";
import type { SettingsPanel } from "@/lib/settingsNavigation";
import { SettingsPagePresentation } from "./SettingsSurface";

const Profile = lazy(() => import("../ProfileSettings"));
const Appearance = lazy(() => import("../AppearanceSettings"));
const AI = lazy(() => import("../AISettings"));
const RecapSections = lazy(() => import("./recap/RecapSections"));
const Health = lazy(() => import("../SourceHealth"));
const Connections = lazy(() => import("../McpSettings"));
const Tags = lazy(() => import("../TagManager"));
const Integrations = lazy(() => import("../IntegrationsSettings"));
const Newsletters = lazy(() => import("../NewsletterSettings"));
const ImportFeeds = lazy(() => import("../FeedImporter"));
const Navigation = lazy(() => import("../NavCustomizer"));
const Admin = lazy(() => import("../AdminErrorDashboard"));

export const settingsSections: { id: SettingsPanel; label: string; description: string; group: string; icon: LucideIcon }[] = [
  { id: "profile", label: "Profile & security", description: "Your name, password, sign-in security and account", group: "Account", icon: User },
  { id: "appearance", label: "Appearance", description: "Theme and visual style", group: "Reading", icon: Palette },
  { id: "navigation", label: "Navigation", description: "Order and visibility of sidebar sections", group: "Reading", icon: LayoutList },
  { id: "ai", label: "AI settings", description: "Recaps, schedules, audio, prompts, models and keys", group: "Intelligence", icon: Bot },
  { id: "recap-sections", label: "Recap sections", description: "Edit editions, sections and their sources", group: "Intelligence", icon: LayoutList },
  { id: "mcp", label: "AI connections", description: "Connect your assistants and control their access", group: "Intelligence", icon: Plug },
  { id: "source-health", label: "Source Health", description: "Source reliability, cleanup and review emails", group: "Sources", icon: Rss },
  { id: "tags", label: "Tags", description: "Organize your articles", group: "Sources", icon: Tag },
  { id: "newsletter", label: "Newsletter setup", description: "Your inbound newsletter email address", group: "Sources", icon: Mail },
  { id: "import-feeds", label: "Import feeds", description: "Add subscriptions from an OPML file", group: "Sources", icon: Upload },
  { id: "integrations", label: "Integrations", description: "Source adapters and optional fetch providers", group: "Sources", icon: Plug },
  { id: "admin", label: "Administration", description: "System health, actionable errors and users", group: "Administration", icon: ShieldAlert },
];

type Props = {
  panel: SettingsPanel; feeds: Feed[]; tags: ArticleTag[]; stories: Story[];
  onFeedsChanged: () => void; onArticlesChanged: () => void;
  navOrder: string[]; navHidden: string[];
  onNavigationChange: (order: string[], hidden: string[]) => Promise<void>;
};
export default function SettingsWorkspace({ panel, feeds, tags, stories, onFeedsChanged, onArticlesChanged, navOrder, navHidden, onNavigationChange }: Props) {
  const [, setPanel] = useRouteField("panel");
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
  const activePanel = panel === "settings" ? "profile" : panel;
  const activeSection = settingsSections.find(s => s.id === activePanel)!;
  if (!desktop && panel === "settings") return <div className="flex min-h-0 flex-1 flex-col pb-[env(safe-area-inset-bottom,0px)]" aria-label="Settings workspace">
    <div className="shrink-0 border-b border-border px-4 py-2">
      <button onClick={close} className="flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4"/>Back to reading</button>
    </div>
    <nav aria-label="Settings sections" className="min-h-0 flex-1 overflow-y-auto px-4">
      {sections.map(({ id, label, description, icon: Icon }) => <button key={id} onClick={() => setPanel(id)} className="flex min-h-16 w-full items-center gap-3 border-b border-border py-4 text-left hover:bg-secondary/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary focus-visible:-outline-offset-2">
        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true"/>
        <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{label}</span><span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{description}</span></span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true"/>
      </button>)}
    </nav>
  </div>;
  let content;
  switch (activePanel) {
    case "profile": content = <Profile open onClose={close} onBack={back} onAccountDeleted={signOut} />; break;
    case "appearance": content = <Appearance open onClose={close} onBack={back} />; break;
    case "ai": content = <AI open onClose={close} onBack={back} feeds={feeds} stories={stories.map(s => ({ id: s.id, name: s.name, icon: s.icon, autoEnrichSchedule: s.autoEnrichSchedule, lastEnrichedAt: s.lastEnrichedAt }))} onOpenManager={type => setPanel(type === "newsletter" ? "newsletters" : type === "youtube" ? "youtube" : type === "crawler" ? "crawlers" : type === "x" ? "x" : "feeds")} />; break;
    case "recap-sections": content = <RecapSections feeds={feeds} onClose={close} onBack={back} />; break;
    case "source-health": content = <Health onClose={close} onBack={back} onChanged={onFeedsChanged} />; break;
    case "mcp": content = <Connections open onClose={close} onBack={back} />; break;
    case "tags": content = <Tags open onOpenChange={open => { if (!open) close(); }} onBack={back} tags={tags} onTagsChanged={onFeedsChanged} />; break;
    case "integrations": content = <Integrations open onClose={close} onBack={back} feeds={feeds} />; break;
    case "newsletter": content = <Newsletters open onClose={close} onBack={back} />; break;
    case "import-feeds": content = <ImportFeeds onClose={close} onBack={back} onFeedsChanged={changed} />; break;
    case "navigation": content = <Navigation open onClose={close} onBack={back} order={navOrder} hidden={navHidden} onChange={onNavigationChange} />; break;
    case "admin": content = admin === null ? <p className="p-6 text-sm" role="status">Checking access…</p> : admin ? <Admin open onClose={close} onBack={back} /> : <p className="p-6 text-sm" role="alert">Administrator access is required.</p>; break;

  }
  return <div className="flex min-h-0 flex-1 flex-col pb-[env(safe-area-inset-bottom,0px)] lg:flex-row" aria-label="Settings workspace">
    {desktop && <nav aria-label="Settings sections" className="w-52 shrink-0 overflow-y-auto border-r border-border px-3 py-4">
      <button onClick={close} className="mb-4 flex w-full items-center gap-2 px-2 py-2 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4"/>Back to reading</button>
      {sections.map(s => <button key={s.id} onClick={() => setPanel(s.id)} aria-current={activePanel === s.id ? "page" : undefined} className={`mb-1 block w-full rounded-md px-3 py-2 text-left text-sm transition-colors ${activePanel === s.id ? "bg-secondary font-medium text-foreground" : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground"}`}>{s.label}</button>)}
    </nav>}
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3 sm:px-6">
        {!desktop && <button onClick={back} aria-label="Back to settings" className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary"><ArrowLeft className="h-4 w-4"/></button>}
        <h2 className="text-base font-semibold">{activeSection.label}</h2>
      </header>
      <SettingsPagePresentation><div key={activePanel} className="flex min-h-0 min-w-0 flex-1 flex-col"><Suspense fallback={<p role="status" className="p-6 text-sm text-muted-foreground">Loading settings…</p>}>{content}</Suspense></div></SettingsPagePresentation>
    </div>
  </div>;
}
