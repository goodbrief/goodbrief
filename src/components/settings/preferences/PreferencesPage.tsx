import { ApiError } from "@/lib/http";
import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { fetchAISettingsDefaults, fetchAISettingsPreferences, fetchUserPreferences } from "@/lib/preferencesApi";
import { settingsDestination } from "@/lib/settingsNavigation";
import { recapApi, type Edition } from "@/lib/recapModulesApi";
import type { Feed } from "@/types/rss";
import type { Story } from "@/types/stories";
import { AudioSettings } from "../../AudioSettings";
import { Switch } from "@/components/ui/switch";
import PreferenceForm, { type EditorData } from "./PreferenceForm";
import ProviderKeys from "./ProviderKeys";
import PodcastProcessing from "./PodcastProcessing";
import Budgets from "./Budgets";
import FeatureSettings from "./FeatureSettings";
import Fallbacks from "./Fallbacks";
import RecapPreferences from "./RecapPreferences";
import LegacyWidgetPreferences from "./LegacyWidgetPreferences";
import Schedules from "./Schedules";
import EmailDelivery from "./EmailDelivery";
import RecapSections from "../recap/RecapSections";

type Page = "audio" | "editions" | "schedules" | "legacy-widgets" | "email" | "top-stories" | "provider-keys" | "processing" | "features" | "prompts" | "fallbacks" | "budgets";
type Props = { page: Page; feeds: Feed[]; stories: Story[]; onClose: () => void; onBack: () => void };

function Audio({ prefs }: EditorData) {
  const [tts, setTts] = useState(prefs.tts ?? {});
  const navigate = useNavigate(), location = useLocation();
  return <PreferenceForm draft={{ tts }}><AudioSettings value={tts} onChange={setTts}
    onOpenKeys={() => navigate(settingsDestination(location.search, "connections", "provider-keys"))} /></PreferenceForm>;
}

function TopStories({ prefs }: EditorData) {
  const [enabled, setEnabled] = useState(!!prefs.top_stories_enabled);
  return <PreferenceForm draft={{ top_stories_enabled: enabled }} onSaved={() => window.dispatchEvent(new CustomEvent("goodbrief:top-stories-enabled", { detail: { enabled } }))}>
    <label className="flex items-center gap-3"><Switch checked={enabled} onCheckedChange={setEnabled} />Enable Top Stories</label>
    <p className="text-sm text-muted-foreground">Group related coverage after feed syncs and show the Trending view in All Articles.</p>
  </PreferenceForm>;
}

export default function PreferencesPage({ page, feeds, stories, onBack, onClose }: Props) {
  const { hash } = useLocation();
  const [data, setData] = useState<(EditorData & { editions: Edition[] }) | null>(null);
  const [error, setError] = useState(false);
  const [revision, reload] = useState(0);
  useEffect(() => {
    let current = true;
    const keyStatus = ["features", "provider-keys", "fallbacks", "processing"].includes(page);
    const needsEditions = ["editions", "schedules", "email", "legacy-widgets", "features"].includes(page);
    const needsDefaults = ["editions", "features", "prompts", "fallbacks"].includes(page);
    setData(null); setError(false);
    Promise.all([keyStatus ? fetchAISettingsPreferences() : fetchUserPreferences(),
    needsDefaults ? fetchAISettingsDefaults() : { models: {}, prompts: {}, recapOutputLanguages: [], recapOutputLanguageDefault: "en" },
    needsEditions ? recapApi.editions().catch((err: unknown) => {
      if (err instanceof ApiError && err.status === 404) return [];
      throw err;
    }) : []]).then(([prefs, defaults, editions]) => {
      if (current) setData({ prefs, defaults, editions });
    }).catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, [page, revision]);
  if (error) return <div role="alert" className="p-4">Could not load settings. <button className="text-primary underline" onClick={() => reload(n => n + 1)}>Retry</button></div>;
  if (!data) return <p role="status" className="p-4">Loading settings…</p>;
  switch (page) {
    case "editions": return <div className="min-h-0 flex-1 overflow-y-auto">
      <RecapSections feeds={feeds} mode="editions" focusEdition={hash.startsWith("#recap-deduplicate-") ? hash.slice("#recap-deduplicate-".length) : ""} onBack={onBack} onClose={onClose} onEditionChange={() => reload(n => n + 1)} />
      <RecapPreferences {...data} feeds={feeds} hasEditions={!!data.editions.length} />
    </div>;
    case "schedules": return <Schedules {...data} feeds={feeds} stories={stories} />;
    case "legacy-widgets": return data.editions.length ? null : <LegacyWidgetPreferences {...data} />;
    case "email": return <EmailDelivery {...data} />;
    case "audio": return <Audio {...data} />;
    case "top-stories": return <TopStories {...data} />;
    case "provider-keys": return <ProviderKeys {...data} />;
    case "processing": return <PodcastProcessing {...data} />;
    case "features": case "prompts": return <FeatureSettings {...data} featureModels={page === "features"} />;
    case "fallbacks": return <Fallbacks {...data} />;
    case "budgets": return <Budgets {...data} />;
  }
}


export function EditionPages({ page, ...props }: Props & { page: "editions" | "audio" | "schedules" }) {
  const [visited, setVisited] = useState([page]);
  useEffect(() => { setVisited(previous => previous.includes(page) ? previous : [...previous, page]); }, [page]);
  return <>{visited.filter(id => id !== "schedules" || page === "schedules").map(id => <div key={id} hidden={id !== page} className={id === page ? "flex min-h-0 flex-1 flex-col" : undefined}>
    <PreferencesPage {...props} page={id} />
  </div>)}</>;
}
