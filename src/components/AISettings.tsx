import RecapSectionsLink from "./settings/recap/RecapSectionsLink";
import { zoneLabel } from "@/lib/scheduleTimeZone";
import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import type { DigestRunResponse } from "@/lib/api";
import { errorMessage } from "@/lib/errorMessage";
import { newsletters, legacyRecapFor } from "@/adapters/registry";
import { Modal } from "@/components/ui/modal";
import SettingsSectionBody from "./settings/SettingsSectionBody";
import SettingsSectionHeader from "./settings/SettingsSectionHeader";
import { useSettingsSurface } from "./settings/SettingsSurface";
import { useState, useEffect, useRef } from "react";
import { useRouteField } from "@/hooks/useAppRoute";
import { Eye, EyeOff, Key, FileText, Save, Check, ChevronDown, ChevronRight, ExternalLink, Newspaper, Plus, Trash2, RotateCcw, Info, Clock, Play, Loader2, Mail, Youtube, Sparkles, CalendarClock, Globe, Sun, TrendingUp, Headphones, Podcast, Languages } from "lucide-react";
import { http } from "@/lib/http";
import { AudioSettings } from "@/components/AudioSettings";
import type { TtsSettings as TtsConfig } from "@/lib/ttsApi";
import { PODCAST_STT_MODELS, podcastSttModelHelp } from "@/lib/podcastSttModels";
import { assertDigestRunSucceeded,digestRunIsPending } from "@/lib/api";
import { AI_FEATURES, AVAILABLE_MODELS, BUILT_IN_RECAPS, builtInRecaps, DEFAULT_AI_MODEL, DEFAULT_RECAP_SOURCE_FILTERS, fetchUserPreferences, fetchAISettingsPreferences, fetchAISettingsDefaults, saveUserPreferences, type RecapsPreferences, type RecapSchedule, type YouTubeEpisodeRecapConfig, type PodcastEpisodeRecapConfig, type RecapSourceFilters, type RecapExtras, type StockTimeframe, type WeatherMetric } from "@/lib/preferencesApi";
import { formatStorySchedule } from "@/lib/storySchedule";
import { ModelSelect } from "./ModelSelect";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import SchedulePicker, { formatScheduleConfig, type ScheduleConfig, DEFAULT_SCHEDULE } from "@/components/SchedulePicker";
import XManager from "@/components/XManager";
import type { Feed } from "@/types/rss";

const SHARED_DOMAIN = import.meta.env.VITE_SHARED_DOMAIN || "goodbrief.co";
const DEFAULT_NEWSLETTER_DOMAIN = import.meta.env.VITE_DEFAULT_NEWSLETTER_DOMAIN || "mail.goodbrief.co";

// Lookback explainer shown in the Custom Recaps section
const CUSTOM_RECAP_CONTEXT = "Lookback window matches the recap's schedule interval — weekly schedule = 7 days, bi-weekly ≈ 3–4 days, daily = 24h. Adjusts automatically when you change the schedule. Windows count when an article arrived in GoodBrief (not its publication date), so slow-syncing sources are never skipped for arriving late.";

// Default schedules for built-in recaps
const DEFAULT_SCHEDULES: Record<string, RecapSchedule> = {
  morning: { hour: 7, days: [] },       // every day at 7:00
  evening: { hour: 17, days: [] },      // every day at 17:00
};

const DAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function formatSchedule(schedule: RecapSchedule, zone: string): string {
  const h = schedule.hour;
  const hStr = `${h.toString().padStart(2, "0")}:00 (${zoneLabel(zone)})`;
  if (!schedule.days || schedule.days.length === 0) return `Daily at ${hStr}`;
  if (schedule.days.length === 7) return `Daily at ${hStr}`;
  const dayNames = schedule.days.sort((a, b) => a - b).map(d => DAYS_SHORT[d]);
  return `${dayNames.join(", ")} at ${hStr}`;
}

function formatAudioMinutes(seconds: unknown): string {
  const minutes = Number(seconds || 0) / 60;
  if (!minutes) return "";
  return `${minutes < 10 ? minutes.toFixed(1) : Math.round(minutes)} audio min`;
}

interface UsageTotals<T = number> { tokens: T; calls: number; audio_seconds: number }
interface UsageReport {
  today: UsageTotals;
  month: UsageTotals;
  by_feature: (UsageTotals<number | string> & { feature: string })[];
  by_key: (UsageTotals<number | string> & { key_id: string; provider: string; key_source: string })[];
}

type PodcastSttProvider = "xai" | "gemini" | "openrouter";

function podcastSttKeyAvailable(provider: PodcastSttProvider, keys: { xai?: string; gemini?: string; openrouter?: string }): boolean {
  return !!keys[provider]?.trim();
}

function effectivePodcastSttProvider(
  requested: PodcastSttProvider,
  keys: { xai?: string; gemini?: string; openrouter?: string },
): PodcastSttProvider {
  if (podcastSttKeyAvailable(requested, keys)) return requested;
  return (["xai", "gemini", "openrouter"] as PodcastSttProvider[]).find((provider) => podcastSttKeyAvailable(provider, keys)) || requested;
}

function usageKeyLabel(keyId: string, provider: string): string {
  const labels: Record<string, string> = {
    "own-gemini": "Your Gemini key",
    "own-gemini-grounding": "Your Gemini grounding key",
    "own-openrouter": "Your OpenRouter key",
    "own-xai": "Your xAI key",
    "shared-free-gemini": "Shared free Gemini key (historical)",
    "shared-paid-gemini": "Shared paid Gemini key (historical)",
  };
  return labels[keyId] || `${provider || "AI"} key (historical)`;
}

function RecapSchedulePicker({ value, onChange }: { value: RecapSchedule; onChange: (s: RecapSchedule) => void }) {
  const { zone } = useReaderTimeZone();
  const hours = Array.from({ length: 24 }, (_, i) => i);
  return (
    <div className="space-y-3">
      <div>
        <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block mb-1.5">Time ({zoneLabel(zone)})</label>
        <select
          value={value.hour}
          onChange={(e) => onChange({ ...value, hour: parseInt(e.target.value) })}
          className="w-full text-xs bg-secondary rounded-lg px-3 py-2 outline-none ring-1 ring-transparent focus:ring-primary appearance-none cursor-pointer text-foreground"
        >
          {hours.map(h => (
            <option key={h} value={h}>{h.toString().padStart(2, "0")}:00</option>
          ))}
        </select>
      </div>
      <div>
        <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block mb-1.5">Days (empty = every day)</label>
        <div className="flex gap-1.5 flex-wrap">
          {DAYS_SHORT.map((day, idx) => {
            const active = value.days?.includes(idx);
            return (
              <button
                key={day}
                type="button"
                onClick={() => {
                  const days = value.days || [];
                  const next = active ? days.filter(d => d !== idx) : [...days, idx];
                  onChange({ ...value, days: next });
                }}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                  active
                    ? "bg-primary text-primary-foreground"
                    : "bg-secondary text-muted-foreground hover:text-foreground"
                }`}
              >
                {day}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground mt-1">
          {formatSchedule(value, zone)}
        </p>
      </div>
    </div>
  );
}

interface AISettingsProps {
  open: boolean;
  onClose: () => void;
  onBack?: () => void;
  feeds?: Feed[];
  stories?: { id: string; name: string; icon: string; autoEnrichSchedule: string | null; lastEnrichedAt: string | null; archived?: boolean }[];
  onOpenManager?: (type: "newsletter" | "youtube" | "rss" | "crawler" | "x") => void;
}

export default function AISettings({ open, onClose, onBack, feeds = [], stories = [], onOpenManager }: AISettingsProps) {
  const { zone, displayZone: timeZone } = useReaderTimeZone();
  const surface = useSettingsSurface();
  const { toast } = useToast();
  const { user } = useAuth();
  const savedKeyFields = useRef(new Set<string>());
  const [geminiKey, setGeminiKey] = useState("");
  const [geminiFreeTier, setGeminiFreeTier] = useState(true);
  const [geminiGroundingKey, setGeminiGroundingKey] = useState("");
  const [geminiPaidOn429, setGeminiPaidOn429] = useState(false);
  const [openRouterOn429, setOpenRouterOn429] = useState(false);
  const [openRouterFallbackModel, setOpenRouterFallbackModel] = useState("");
  const [youtubeKey, setYoutubeKey] = useState("");
  const [xBearerKey, setXBearerKey] = useState("");
  const [openRouterKey, setOpenRouterKey] = useState("");
  const [showOpenRouterKey, setShowOpenRouterKey] = useState(false);
  const [brightDataKey, setBrightDataKey] = useState("");
  const [brightDataZone, setBrightDataZone] = useState("web_unlocker1");
  const [showBrightDataKey, setShowBrightDataKey] = useState(false);
  const [firecrawlKey, setFirecrawlKey] = useState("");
  const [showFirecrawlKey, setShowFirecrawlKey] = useState(false);
  const [xaiKey, setXaiKey] = useState("");
  const [showXaiKey, setShowXaiKey] = useState(false);
  const [ttsSettings, setTtsSettings] = useState<TtsConfig>({});
  const ttsProvider = ttsSettings.provider || "auto";
  const [podcastSttProvider, setPodcastSttProvider] = useState<PodcastSttProvider>("xai");
  const [podcastSttModel, setPodcastSttModel] = useState("openai/gpt-4o-mini-transcribe");
  const [podcastSttAutoSelected, setPodcastSttAutoSelected] = useState<{ from: PodcastSttProvider; to: PodcastSttProvider } | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [showXKey, setShowXKey] = useState(false);
  const [models, setModels] = useState<Record<string, string>>({});
  const [modelDefaults, setModelDefaults] = useState<Record<string, string>>({});
  const [appliedScenario, setAppliedScenario] = useState<string | null>(null);
  // Setup scenarios: one click configures every feature's model to match the
  // chosen key strategy. Slot states: ok | cost (small per-use fee) | off.
  const SCENARIOS: { id: string; title: string; badge?: string; note: string; slots: [string, "ok" | "cost" | "off", string?][] }[] = [
    { id: "gemini_free_or_search", title: "Gemini free + OpenRouter search", badge: "Recommended · tested", note: "Free Gemini key for ordinary text and video; grounded features run on DeepSeek v4 Flash via OpenRouter, which is also configured as the backup when a selected Gemini model hits a 429 quota or 503 high-demand response. The ~ alias tracks the latest snapshot. Needs: Gemini + OpenRouter key.",
      slots: [["Text-AI", "ok", "free"], ["Web search", "ok", "~$0.001/search via OpenRouter"], ["YouTube", "ok", "free"]] },
    { id: "gemini_free", title: "Gemini Free Tier", badge: "Tested", note: "One free Gemini key (AI Studio, no billing). Needs: Gemini key.",
      slots: [["Text-AI", "ok", "free"], ["Web search", "off", "not available"], ["YouTube", "ok", "free"]] },
    { id: "gemini_paid", title: "Gemini with billing", badge: "Tested", note: "One billing-enabled Gemini key provides full coverage. Actual quotas and charges follow your Google AI account. Needs: Gemini key with billing.",
      slots: [["Text-AI", "cost", "provider pricing"], ["Web search", "cost", "provider pricing"], ["YouTube", "cost", "provider pricing"]] },
  ];
  type CoverageSlot = { slot: string; model: string; status: "ok" | "warning" | "error"; ms: number; detail?: string };
  type CoverageRouteStep = { when: string; provider: string; model: string; key_id: string; tier: string; probe?: CoverageSlot };
  type CoverageRoute = { label: string; steps: CoverageRouteStep[]; unavailable?: string };
  const [coverage, setCoverage] = useState<{ text: CoverageSlot; search: CoverageSlot; youtube: CoverageSlot; podcast: CoverageSlot; x: CoverageSlot; routing?: CoverageRoute[] } | null>(null);
  const [coverageRunning, setCoverageRunning] = useState(false);
  const runCoverageTest = async () => {
    setCoverageRunning(true);
    try {
      setCoverage(await http.post<typeof coverage>("/api/auth/key-coverage-test", undefined, { timeoutMs: 30_000 }));
    } catch (e: unknown) {
      toast({ title: "Coverage test failed", description: errorMessage(e) || "Request failed", variant: "destructive" });
    } finally {
      setCoverageRunning(false);
    }
  };

  const openPodcastSttSettings = () => {
    setActiveTab("keys");
    // The target mounts only after the tab changes.
    window.setTimeout(() => {
      document.getElementById("podcast-stt-settings")?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 0);
  };

  const applyScenario = (id: string) => {
    const next: Record<string, string> = {};
    // Article/story chat (including Fact-check), story search, and article
    // summaries are grounded call sites; this scenario points their shared
    // preference keys at OpenRouter.
    const SEARCH_FEATURES = ["article_ai_chat", "article_content", "dataset_enrichment"];
    for (const f of AI_FEATURES) {
      if (f.usesRecapModel) continue;
      next[f.id] = !f.nativeOnly && id === "gemini_free_or_search" && SEARCH_FEATURES.includes(f.id)
        ? "~deepseek/deepseek-v4-flash-latest"
        : modelDefaults[f.id] || f.defaultModel;
    }
    for (const recap of BUILT_IN_RECAPS) next[recap.id] = modelDefaults[recap.id] || modelDefaults.digest || DEFAULT_AI_MODEL;
    for (const [recapId, recap] of Object.entries(recaps)) {
      if (recap.isCustom) next[recapId] = modelDefaults[recapId] || modelDefaults.digest || DEFAULT_AI_MODEL;
    }
    for (const { prompt } of newsletters) next[prompt.id] = modelDefaults[prompt.id] || DEFAULT_AI_MODEL;
    setModels((prev) => ({ ...prev, ...next }));
    // "with billing" = the MAIN key can ground; the free+paid combo grounds
    // via the separate grounding key field instead.
    setGeminiFreeTier(id !== "gemini_paid");
    setOpenRouterOn429(id === "gemini_free_or_search" && !!openRouterKey.trim());
    setOpenRouterFallbackModel(id === "gemini_free_or_search" ? "~deepseek/deepseek-v4-flash-latest" : "");
    setAppliedScenario(id);
  };
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [activeTab, setActiveTab] = useRouteField("aiTab");
  const [usage, setUsage] = useState<UsageReport | null>(null);
  const keyUsageRows = usage?.by_key || [];
  const maxKeyTokens = Math.max(...keyUsageRows.map((key) => Number(key.tokens)), 1);
  const [capsDraft, setCapsDraft] = useState<Record<string, string>>({});
  const [capsSaved, setCapsSaved] = useState(false);
  useEffect(() => {
    if (activeTab !== "usage") return;
    http.get<UsageReport>("/api/auth/llm-usage").then(setUsage).catch(() => {});
    fetchUserPreferences().then((p) => {
      const c = p?.llm_caps || {};
      setCapsDraft(Object.fromEntries((["own_gemini_daily_tokens","own_gemini_daily_calls","own_openrouter_daily_tokens","own_openrouter_daily_calls","own_xai_daily_calls"] as const).map(k => [k, c[k] ? String(c[k]) : ""])));
    }).catch(() => {});
  }, [activeTab]);
  // customizable feature prompts: keyed by feature.id, value is user-overridden prompt (empty = use default)
  const [featureCustomPrompts, setFeatureCustomPrompts] = useState<Record<string, string>>({});
  const [topStoriesEnabled, setTopStoriesEnabled] = useState(false);
  const [expandedPrompt, setExpandedPrompt] = useState<string | null>(null);
  const [showYoutubeKey, setShowYoutubeKey] = useState(false);
  // Recaps state
  const [recaps, setRecaps] = useState<RecapsPreferences>({});
  const [expandedRecap, setExpandedRecap] = useState<string | null>(null);
  const [newRecapLabel, setNewRecapLabel] = useState("");
  const [newRecapDescription, setNewRecapDescription] = useState("");
  const [newRecapPrompt, setNewRecapPrompt] = useState("");
  const [newRecapSchedule, setNewRecapSchedule] = useState<RecapSchedule>({ hour: 8, days: [] });
  const [showAddRecap, setShowAddRecap] = useState(false);
  const [runningRecap, setRunningRecap] = useState<string | null>(null);
  // YouTube Episode Brief recap state
  const [youtubeEpisodeRecap, setYoutubeEpisodeRecap] = useState<YouTubeEpisodeRecapConfig>({ enabled: true, emailEnabled: false, customPrompt: "" });
  const [youtubeEpisodeExpanded, setYoutubeEpisodeExpanded] = useState(false);
  const [podcastEpisodeRecap, setPodcastEpisodeRecap] = useState<PodcastEpisodeRecapConfig>({ enabled: true, emailEnabled: false, customPrompt: "" });
  const [podcastEpisodeExpanded, setPodcastEpisodeExpanded] = useState(false);
  const [recapOutputLanguage, setRecapOutputLanguage] = useState("en");
  const [recapOutputLanguages, setRecapOutputLanguages] = useState<Array<{ code: string; label: string }>>([
    { code: "en", label: "English" },
  ]);
  // Canonical default prompts from backend
  const [promptDefaults, setPromptDefaults] = useState<Record<string, string>>({});
  // Recap extras (weather + stocks for morning/evening)
  const [recapExtras, setRecapExtras] = useState<{ morning?: RecapExtras; evening?: RecapExtras }>({});
  const [weatherLocations, setWeatherLocations] = useState<{ id: string; city: string }[]>([]);
  const [marketTickers, setMarketTickers] = useState<{ symbol: string; label: string }[]>([]);
  // Source type filters for digests
  const [sourceFilters, setSourceFilters] = useState<RecapSourceFilters>({ ...DEFAULT_RECAP_SOURCE_FILTERS });
  // X Manager modal (for custom recap feed selection)
  const [showXManager, setShowXManager] = useState(false);

  const runRecapNow = async (digestType: string, label: string) => {
    setRunningRecap(digestType);
    try {
      const data = await http.post<DigestRunResponse>("/api/digests/generate", { digestType, force: true });
      if(digestRunIsPending(data)) {
        toast({title:`${label} test is running`,description:"Running in the background. Return to What's New when it finishes; your scheduled recap is unaffected."});
        return;
      }
      // 200 can still mean "nothing generated" — reason lives in results[].
      assertDigestRunSucceeded(data);
      toast({ title: `${label} test generated`, description: "Check What's New. Your scheduled recap is unaffected." });
    } catch (err: unknown) {
      const msg = String(errorMessage(err) || err);
      toast({
        title: "Generation failed",
        description: msg.includes("429") ? "AI rate limit reached. Try again in a moment." : msg,
        variant: "destructive",
      });
    } finally {
      setRunningRecap(null);
    }
  };

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setPreferencesReady(false);
    Promise.all([fetchAISettingsDefaults(), fetchAISettingsPreferences()])
      .then(([defaults, p]) => {
        setPromptDefaults(defaults.prompts);
        setModelDefaults(defaults.models);
        const supportedRecapLanguages = defaults.recapOutputLanguages?.length
          ? defaults.recapOutputLanguages
          : [{ code: "en", label: "English" }];
        const defaultRecapLanguage = defaults.recapOutputLanguageDefault || "en";
        const savedRecapLanguage = p.recap_output_language || defaultRecapLanguage;
        setRecapOutputLanguages(supportedRecapLanguages);
        setRecapOutputLanguage(supportedRecapLanguages.some((language) => language.code === savedRecapLanguage)
          ? savedRecapLanguage
          : defaultRecapLanguage);
        savedKeyFields.current = new Set(Object.keys(p.api_keys || {}));
        setGeminiKey(p.api_keys?.gemini || "");
        setGeminiFreeTier(p.api_keys?.gemini_free_tier ?? !p.api_keys?.gemini_grounding_capable);
        const savedGeminiGroundingKey = p.api_keys?.gemini_grounding || "";
        const savedOpenRouterKey = p.api_keys?.openrouter || "";
        setGeminiGroundingKey(savedGeminiGroundingKey);
        setGeminiPaidOn429(p.ai_fallback?.gemini_paid_on_429 === true && !!savedGeminiGroundingKey);
        const savedOpenRouterFallbackModel = p.ai_fallback?.openrouter_model || "";
        const savedOpenRouterEnabled = p.ai_fallback?.openrouter_on_429 ?? !!savedOpenRouterFallbackModel;
        setOpenRouterOn429(savedOpenRouterEnabled && !!savedOpenRouterKey);
        setOpenRouterFallbackModel(savedOpenRouterFallbackModel);
        setYoutubeKey(p.api_keys?.youtube || "");
        setXBearerKey(p.api_keys?.x_bearer || "");
        setOpenRouterKey(savedOpenRouterKey);
        setBrightDataKey(p.api_keys?.brightdata || "");
        setBrightDataZone(p.api_keys?.brightdata_zone || "web_unlocker1");
        setFirecrawlKey(p.api_keys?.firecrawl || "");
        setXaiKey(p.api_keys?.xai || "");
        setTtsSettings(p.tts || {});
        const savedSttProvider: PodcastSttProvider = p.podcast_stt?.provider === "openrouter" ? "openrouter" : p.podcast_stt?.provider === "gemini" ? "gemini" : "xai";
        const effectiveSttProvider = effectivePodcastSttProvider(savedSttProvider, p.api_keys || {});
        setPodcastSttProvider(effectiveSttProvider);
        setPodcastSttAutoSelected(effectiveSttProvider === savedSttProvider ? null : { from: savedSttProvider, to: effectiveSttProvider });
        const savedSttModel = p.podcast_stt?.model || "";
        setPodcastSttModel(effectiveSttProvider === "gemini"
          ? (savedSttProvider === "gemini" && !savedSttModel.includes("/") ? savedSttModel || DEFAULT_AI_MODEL : DEFAULT_AI_MODEL)
          : effectiveSttProvider === "openrouter"
            ? (savedSttProvider === "openrouter" && savedSttModel.includes("/") ? savedSttModel : "openai/gpt-4o-mini-transcribe")
            : "openai/gpt-4o-mini-transcribe");
        const m: Record<string, string> = {};
        for (const f of AI_FEATURES) {
          if (f.usesRecapModel) continue;
          m[f.id] = p.model_preferences?.[f.id] || defaults.models[f.id] || f.defaultModel;
        }
        for (const r of BUILT_IN_RECAPS) {
          m[r.id] = p.model_preferences?.[r.id] || defaults.models[r.id] || defaults.models.digest || DEFAULT_AI_MODEL;
        }
        for (const { prompt } of newsletters) m[prompt.id] = p.model_preferences?.[prompt.id] || defaults.models[prompt.id] || DEFAULT_AI_MODEL;
        const savedRecaps = p.recaps || {};
        const merged: RecapsPreferences = {};
        for (const r of BUILT_IN_RECAPS) {
          merged[r.id] = {
            ...savedRecaps[r.id],
            enabled: savedRecaps[r.id]?.enabled ?? r.defaultEnabled,
            customPrompt: savedRecaps[r.id]?.customPrompt ?? "",
            schedule: savedRecaps[r.id]?.schedule ?? DEFAULT_SCHEDULES[r.id],
            emailEnabled: savedRecaps[r.id]?.emailEnabled ?? r.defaultEnabled,
          };
        }
        for (const [key, val] of Object.entries(savedRecaps)) {
          if (val.isCustom) {
            merged[key] = val;
            m[key] = p.model_preferences?.[key] || defaults.models[key] || defaults.models.digest || DEFAULT_AI_MODEL;
          }
        }
        setModels(m);
        setRecaps(merged);
        setTopStoriesEnabled(p.top_stories_enabled === true);
        // Load customizable feature prompts
        const fcp: Record<string, string> = {};
        for (const f of AI_FEATURES) {
          if (f.customizable) fcp[f.id] = p.custom_prompts?.[f.id] || "";
        }
        for (const { prompt } of newsletters) fcp[prompt.id] = p.custom_prompts?.[prompt.id] || "";
        setFeatureCustomPrompts(fcp);
        setYoutubeEpisodeRecap({
          enabled: p.youtube_episode_recap?.enabled ?? true,
          emailEnabled: p.youtube_episode_recap?.emailEnabled ?? false,
          customPrompt: p.youtube_episode_recap?.customPrompt ?? "",
        });
        setPodcastEpisodeRecap({
          enabled: p.podcast_episode_recap?.enabled ?? true,
          emailEnabled: p.podcast_episode_recap?.emailEnabled ?? false,
          customPrompt: p.podcast_episode_recap?.customPrompt ?? "",
        });
        setSourceFilters({
          ...DEFAULT_RECAP_SOURCE_FILTERS,
          ...(p.recap_source_filters || {}),
        });
        setRecapExtras(p.recap_extras || {});
        const wp = p.weather;
        if (wp?.locations?.length) setWeatherLocations(wp.locations.map((l) => ({ id: l.id, city: l.city })));
        setMarketTickers(p.market_watchlist?.tickers || []);
        setPreferencesReady(true);
      })
      .catch((err) => {
        console.error("Failed to load AI settings:", err);
        toast({
          title: "Settings could not be loaded",
          description: "Saving is disabled to protect your existing keys and preferences. Reopen Settings to retry.",
          variant: "destructive",
        });
      })
      .finally(() => setLoading(false));
  }, [open]);

  const handleSave = async () => {
    if (!preferencesReady) return;
    setSaving(true);
    try {
      // An untouched blank may have been filled in another session. Only send
      // a clear for fields that were present when loaded or last saved here.
      const keyField = (field: string, value: string) => value || (savedKeyFields.current.has(field) ? "" : undefined);
      const brightdata = keyField("brightdata", brightDataKey);
      const apiKeys = {
        gemini: keyField("gemini", geminiKey),
        gemini_free_tier: geminiFreeTier,
        gemini_grounding: keyField("gemini_grounding", geminiGroundingKey),
        youtube: keyField("youtube", youtubeKey),
        x_bearer: keyField("x_bearer", xBearerKey),
        openrouter: keyField("openrouter", openRouterKey),
        xai: keyField("xai", xaiKey),
        brightdata,
        brightdata_zone: brightdata ? (brightDataZone.trim() || "web_unlocker1") : brightdata,
        firecrawl: keyField("firecrawl", firecrawlKey),
      };
      const paidGeminiFallbackEnabled = geminiPaidOn429 && !!geminiGroundingKey.trim();
      const openRouterFallbackEnabled = openRouterOn429 && !!openRouterKey.trim();
      const savedSttProvider = effectivePodcastSttProvider(podcastSttProvider, apiKeys);
      if (savedSttProvider !== podcastSttProvider) {
        setPodcastSttAutoSelected({ from: podcastSttProvider, to: savedSttProvider });
        setPodcastSttProvider(savedSttProvider);
      }
      await saveUserPreferences({
        api_keys: apiKeys,
        ai_fallback: {
          gemini_paid_on_429: paidGeminiFallbackEnabled || undefined,
          openrouter_on_429: openRouterFallbackEnabled,
          openrouter_model: openRouterFallbackModel.trim() || undefined,
        },
        tts: ttsSettings,
        podcast_stt: {
          provider: savedSttProvider,
          model: savedSttProvider === "openrouter"
            ? podcastSttModel.trim() || "openai/gpt-4o-mini-transcribe"
            : savedSttProvider === "gemini" ? (podcastSttModel.includes("/") ? DEFAULT_AI_MODEL : podcastSttModel.trim() || DEFAULT_AI_MODEL) : undefined,
        },
        model_preferences: models,
        recaps,
        recap_output_language: recapOutputLanguage,
        recap_source_filters: sourceFilters,
        recap_extras: recapExtras,
        youtube_episode_recap: youtubeEpisodeRecap,
        podcast_episode_recap: podcastEpisodeRecap,
        top_stories_enabled: topStoriesEnabled,
        custom_prompts: {
          ...Object.fromEntries(
            Object.entries(featureCustomPrompts).map(([k, v]) => [k, v || ""])
          ),
        },
      });
      savedKeyFields.current = new Set(Object.entries(apiKeys).filter(([, value]) => value).map(([field]) => field));
      window.dispatchEvent(new CustomEvent("goodbrief:top-stories-enabled", {
        detail: { enabled: topStoriesEnabled },
      }));
      setPodcastSttAutoSelected(null);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      toast({ title: "Settings saved", description: "Your preferences have been updated." });
    } catch (err) {
      toast({ title: "Save failed", description: String(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const addCustomRecap = () => {
    if (!newRecapLabel.trim() || !newRecapPrompt.trim()) return;
    const id = `custom_${Date.now()}`;
    setRecaps((prev) => ({
      ...prev,
      [id]: {
        enabled: true,
        label: newRecapLabel.trim(),
        description: newRecapDescription.trim(),
        customPrompt: newRecapPrompt.trim(),
        isCustom: true,
        digestType: id,
        schedule: newRecapSchedule,
      },
    }));
    setNewRecapLabel("");
    setNewRecapDescription("");
    setNewRecapPrompt("");
    setNewRecapSchedule({ hour: 8, days: [] });
    setShowAddRecap(false);
  };

  const removeCustomRecap = (id: string) => {
    setRecaps((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  if (!open) return null;

  const tabs = [
    { id: "recaps" as const, label: "Recaps", icon: <Newspaper className="w-4 h-4" /> },
    { id: "audio" as const, label: "Audio", icon: <Headphones className="w-4 h-4" /> },
    { id: "schedules" as const, label: "Schedules", icon: <CalendarClock className="w-4 h-4" /> },
    { id: "prompts" as const, label: "Other Prompts", icon: <FileText className="w-4 h-4" /> },
    { id: "keys" as const, label: "API Keys", icon: <Key className="w-4 h-4" /> },
    { id: "usage" as const, label: "Usage", icon: <Key className="w-4 h-4" /> },
  ];

  const customRecapIds = Object.entries(recaps)
    .filter(([, v]) => v.isCustom)
    .map(([k]) => k);

  return (
    <>
    <Modal label="AI settings" onClose={onClose} enabled={!surface.embedded}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[85vh] flex flex-col safe-bottom shadow-xl")}>
        {/* Header */}
        <SettingsSectionHeader title="AI settings" onBack={onBack} onClose={onClose} />

        {/* Tabs */}
        <div className="flex border-b border-border px-2 flex-shrink-0 overflow-x-auto">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-3 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
                activeTab === tab.id
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          ))}
        </div>

        {/* Content */}
        <SettingsSectionBody className="space-y-4">
          {loading ? (
            <div className="flex items-center justify-center py-8">
              <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : activeTab === "audio" ? (
            <AudioSettings value={ttsSettings} onChange={setTtsSettings} onOpenKeys={() => setActiveTab("keys")} />
          ) : activeTab === "usage" ? (
            !usage ? (
              <div className="flex items-center justify-center py-16">
                <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
              </div>
            ) : (
            <div className="space-y-5">
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-secondary/50 rounded-xl p-3.5">
                  <p className="text-xs text-muted-foreground">Today</p>
                  <p className="text-lg font-semibold">{(usage.today.tokens/1000).toFixed(1)}k tokens</p>
                  <p className="text-xs text-muted-foreground">{usage.today.calls} requests{usage.today.audio_seconds > 0 ? ` · ${formatAudioMinutes(usage.today.audio_seconds)}` : ""}</p>
                </div>
                <div className="bg-secondary/50 rounded-xl p-3.5">
                  <p className="text-xs text-muted-foreground">Last 30 days</p>
                  <p className="text-lg font-semibold">{(usage.month.tokens/1e6).toFixed(2)}M tokens</p>
                  <p className="text-xs text-muted-foreground">{usage.month.calls} requests{usage.month.audio_seconds > 0 ? ` · ${formatAudioMinutes(usage.month.audio_seconds)}` : ""}</p>
                </div>
              </div>
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">By feature (30d)</p>
                {usage.by_feature.map((f) => {
                  const max = Math.max(...usage.by_feature.map((x) => Number(x.tokens)), 1);
                  return (
                    <div key={f.feature} className="mb-1.5">
                      <div className="flex justify-between text-xs mb-0.5">
                        <span>{f.feature}</span>
                        <span className="text-muted-foreground">{(Number(f.tokens)/1000).toFixed(0)}k · {f.calls}×{Number(f.audio_seconds) > 0 ? ` · ${formatAudioMinutes(f.audio_seconds)}` : ""}</span>
                      </div>
                      <div className="h-1.5 bg-secondary rounded-full overflow-hidden">
                        <div className="h-full bg-primary/60" style={{ width: `${100*Number(f.tokens)/max}%` }} />
                      </div>
                    </div>
                  );
                })}
                {usage.by_feature.length === 0 && <p className="text-xs text-muted-foreground">No AI usage yet.</p>}
              </div>
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">Key usage (30d)</p>
                <div>
                  {keyUsageRows.map((k) => (
                    <div key={`${k.key_id}:${k.provider}:${k.key_source}`} className="mb-1.5">
                      <div className="flex justify-between gap-3 text-xs mb-0.5">
                        <span className="font-medium text-foreground">{usageKeyLabel(k.key_id, k.provider)}</span>
                        <span className="text-muted-foreground text-right">{(Number(k.tokens)/1000).toFixed(1)}k tokens · {k.calls} requests{Number(k.audio_seconds) > 0 ? ` · ${formatAudioMinutes(k.audio_seconds)}` : ""}</span>
                      </div>
                      <div className="h-1.5 bg-secondary rounded-full overflow-hidden">
                        <div className="h-full bg-sky-500/70" style={{ width: `${100 * Number(k.tokens) / maxKeyTokens}%` }} />
                      </div>
                    </div>
                  ))}
                  {keyUsageRows.length === 0 && <p className="text-xs text-muted-foreground">No key usage yet.</p>}
                </div>
                <p className="text-[11px] text-muted-foreground mt-2">Keys are identified only by provider and purpose. GoodBrief never stores a key value or fingerprint in usage records.</p>
                {(usage?.by_feature||[]).some((f) =>String(f.feature).endsWith('-usage-unconfirmed'))&&<p role="status" className="text-xs text-muted-foreground mt-2">Some attempted calls have unconfirmed provider usage. Their missing tokens are not zero cost; check provider billing for the complete charge.</p>}
              </div>
              <p className="text-xs text-muted-foreground">
                Google's free-tier limits are dynamic per project —{" "}
                <a href="https://aistudio.google.com/rate-limit" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">view live limits in AI Studio</a>.
              </p>
              <div className="border-t border-border pt-4">
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">Daily caps for your keys</p>
                <div className="grid grid-cols-2 gap-3">
                  {[["own_gemini_daily_tokens","Gemini: tokens/day"],["own_gemini_daily_calls","Gemini: requests/day"],["own_openrouter_daily_tokens","OpenRouter: tokens/day"],["own_openrouter_daily_calls","OpenRouter: requests/day"],["own_xai_daily_calls","xAI speech: requests/day"]].map(([k, label]) => (
                    <div key={k}>
                      <label className="text-xs text-muted-foreground block mb-1">{label}</label>
                      <input type="number" min="0" placeholder="off"
                        value={capsDraft[k] || ""}
                        onChange={(e) => setCapsDraft((prev) => ({ ...prev, [k]: e.target.value }))}
                        className="w-full text-sm bg-secondary rounded-lg px-3 py-2 outline-none ring-1 ring-transparent focus:ring-primary" />
                    </div>
                  ))}
                </div>
                <button
                  onClick={async () => {
                    try {
                      const llm_caps = Object.fromEntries(
                        Object.entries(capsDraft).map(([key, value]) => [key, Number(value) > 0 ? Number(value) : 0]),
                      );
                      await saveUserPreferences({ llm_caps });
                      setCapsSaved(true); setTimeout(() => setCapsSaved(false), 2000);
                    } catch (err) {
                      toast({ title: "Caps could not be saved", description: String(err), variant: "destructive" });
                    }
                  }}
                  className="mt-3 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors"
                >{capsSaved ? "Saved ✓" : "Save caps"}</button>
                <p className="text-xs text-muted-foreground mt-2">A self-set budget for your own keys, protecting against runaway usage. The search-grounding key counts into the Gemini bucket. 0 or empty removes a cap. Reservations are enforced before each metered call; capped calls fail with a clear message and scheduled recaps skip gracefully.</p>
              </div>
            </div>
            )
          ) : activeTab === "keys" ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-border p-3.5">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-sm font-medium text-foreground">Key coverage</span>
                  <button onClick={runCoverageTest} disabled={coverageRunning}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-secondary text-xs font-medium hover:bg-surface-hover transition-colors disabled:opacity-50">
                    {coverageRunning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                    {coverageRunning ? "Testing…" : coverage ? "Re-run test" : "Run test"}
                  </button>
                </div>
                <div className="space-y-1.5">
                  {([["Text-AI", coverage?.text], ["Web search", coverage?.search], ["YouTube", coverage?.youtube], ["Podcast AI", coverage?.podcast], ["X API", coverage?.x]] as const).map(([label, r]) => (
                    <div key={label} className="flex items-start gap-2 text-xs">
                      <span className={`mt-1 w-2 h-2 rounded-full flex-shrink-0 ${!r ? "bg-muted-foreground/25" : r.status === "ok" ? "bg-green-600" : r.status === "warning" ? "bg-amber-500" : "bg-red-500"}`} />
                      <div className="min-w-0">
                        <span className="text-foreground">{label}</span>
                        {r && <span className={r.status === "warning" ? "text-amber-600 dark:text-amber-400" : r.status === "error" ? "text-red-500" : "text-muted-foreground"}> — {r.detail || `Primary OK (${r.model}, ${(r.ms / 1000).toFixed(1)}s)`}</span>}
                      </div>
                    </div>
                  ))}
                </div>
                {!!coverage?.routing?.length && (
                  <div className="mt-3 pt-3 border-t border-border">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">Current routing from saved settings</p>
                    <div className="space-y-2.5">
                      {coverage.routing.map((route) => (
                        <div key={route.label} className="rounded-lg bg-secondary/60 px-3 py-2">
                          <p className="text-xs font-medium text-foreground mb-1">{route.label}</p>
                          {route.unavailable ? (
                            <p className="text-[11px] text-red-500">Unavailable — {route.unavailable}</p>
                          ) : (
                            <div className="space-y-1">
                              {route.steps.map((step, index) => (
                                <div key={`${step.when}:${step.key_id}:${step.model}`} className="grid grid-cols-[auto_1fr] gap-x-2 text-[11px] leading-4">
                                  <span className={index === 0 ? "font-medium text-foreground" : "text-amber-600 dark:text-amber-400"}>{step.when}</span>
                                  <span className="min-w-0 text-muted-foreground">
                                    {usageKeyLabel(step.key_id, step.provider)} · {step.tier} · <span className="break-all">{step.model}</span>
                                  </span>
                                  {step.probe && (
                                    <span className={`col-start-2 flex items-start gap-1.5 ${step.probe.status === "ok" ? "text-green-600" : "text-red-500"}`}>
                                      <span className={`mt-1.5 h-1.5 w-1.5 flex-shrink-0 rounded-full ${step.probe.status === "ok" ? "bg-green-600" : "bg-red-500"}`} />
                                      <span>
                                        {step.probe.status === "ok"
                                          ? `${index === 0 ? "Primary" : "Backup"} test OK (${(step.probe.ms / 1000).toFixed(1)}s)`
                                          : `${index === 0 ? "Primary" : "Backup"} test failed — ${step.probe.detail || "Unknown error"}`}
                                      </span>
                                    </span>
                                  )}
                                </div>
                              ))}
                              {route.steps.length === 1 && (
                                <p className="text-[10px] text-muted-foreground">
                                  {route.steps[0].provider === "gemini"
                                    ? "No quota/high-demand backup is configured for this route."
                                    : "Selected provider only; Gemini fallbacks do not apply."}
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <p className="text-[11px] text-muted-foreground mt-2">Runs small live calls through every saved primary and configured Gemini/OpenRouter backup — save changes first. Green means the primary and its configured backups are healthy; amber means work can continue but a primary or backup failed; red means no configured route worked. Each row below shows its own test result. Usage records which AI key handled each call. Podcast STT is validated without transcribing audio. The X check makes one News search and one account lookup with your X key; those requests count against your X project. Identical AI probes are reused; each distinct OpenRouter search probe may cost roughly $0.001.</p>
              </div>
              <div className="text-sm text-muted-foreground mb-3">
                <p>AI features need four kinds of coverage: <b>Text-AI</b>, <b>Web search</b>, <b>YouTube</b> (native Gemini video), and <b>Podcast AI</b> (your selected STT provider plus your own Gemini/OpenRouter recap key). <b>X API</b> is separate and always uses your saved X bearer token. The setup cards configure general feature models; podcast and X processing remain explicitly BYOK.</p>
              </div>
              <div className="grid sm:grid-cols-2 gap-2.5 mb-5">
                {SCENARIOS.map((sc) => (
                  <button key={sc.id} onClick={() => applyScenario(sc.id)}
                    className={`text-left rounded-xl border p-3 transition-colors ${appliedScenario === sc.id ? "border-primary bg-primary/5" : "border-border hover:border-muted-foreground"}`}>
                    <div className="flex items-center gap-2 mb-1.5">
                      <p className="text-sm font-semibold">{sc.title}</p>
                      {sc.badge && <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-primary text-primary-foreground">{sc.badge}</span>}
                    </div>
                    <div className="space-y-0.5 mb-1.5">
                      {sc.slots.map(([label, state, note]) => (
                        <div key={label} className="flex items-center gap-1.5 text-xs">
                          <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${state === "ok" ? "bg-green-600" : state === "cost" ? "bg-amber-500" : "bg-red-400"}`} />
                          <span className={state === "off" ? "text-red-500" : "text-muted-foreground"}>{label}{note ? ` — ${note}` : ""}</span>
                        </div>
                      ))}
                    </div>
                    <p className="text-[11px] text-muted-foreground">{sc.note}</p>
                  </button>
                ))}
              </div>
              <div>
                <p className="text-xs text-muted-foreground mb-3">Saved keys are never sent back to your browser. Existing fields represent a saved key: leave unchanged to keep it, replace the entire field to rotate it, or clear it to remove it. Save Changes applies your edits.</p>
                <label className="text-sm font-medium text-foreground mb-1.5 block">Google Gemini API Key</label>
                <div className="relative">
                  <input
                    type={showKey ? "text" : "password"}
                    value={geminiKey}
                    onChange={(e) => setGeminiKey(e.target.value)}
                    placeholder={geminiKey ? "AIza..." : "Enter your Gemini API key"}
                    className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
                    autoComplete="one-time-code"
                    data-1p-ignore
                    data-lpignore="true"
                  />
                  {geminiKey && (
                    <button onClick={() => setShowKey(!showKey)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50 transition-colors">
                      {showKey ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}
                    </button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground mt-1.5">
                  Used for direct Gemini text and native YouTube analysis. Create a key in{" "}
                  <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-0.5">
                    Google AI Studio <ExternalLink className="w-3 h-3" />
                  </a>
                </p>
                {geminiKey && (
                  <label className="flex items-start gap-2 mt-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={geminiFreeTier}
                      onChange={(e) => setGeminiFreeTier(e.target.checked)}
                      className="mt-0.5 accent-primary"
                    />
                    <span className="text-xs text-muted-foreground">
                      <b>My main Gemini key uses the free tier.</b> It will be used for ordinary Gemini
                      text and video, but never for Search Grounding or followed-story research. Configure quota/high-demand fallbacks below.
                    </span>
                  </label>
                )}
                <div className="mt-3">
                  <label className="text-sm font-medium text-foreground mb-1.5 block">
                    Paid Gemini Key <span className="text-xs font-normal text-muted-foreground">(search & followed stories)</span>
                  </label>
                  <input
                    type="password"
                    value={geminiGroundingKey}
                    onChange={(e) => {
                      setGeminiGroundingKey(e.target.value);
                      if (!e.target.value.trim()) setGeminiPaidOn429(false);
                    }}
                    placeholder="Separate billing-enabled key for Search Grounding"
                    className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
                    autoComplete="one-time-code"
                    data-1p-ignore
                    data-lpignore="true"
                  />
                  <p className="text-xs text-muted-foreground mt-1.5">
                    Used directly for native Gemini web search and all followed-story research: planning,
                    coverage review, reports and chart lookups. No free-key fallback. If omitted, those features
                    require a billing-enabled main key marked non-free-tier, or an OpenRouter model.
                    Other Gemini features stay on the main key unless you enable paid-key fallback below.
                  </p>
                </div>
              </div>
              <div className="pt-2">
                <label className="text-sm font-medium text-foreground mb-1.5 block">OpenRouter API Key</label>
                <div className="relative">
                  <input
                    type={showOpenRouterKey ? "text" : "password"}
                    value={openRouterKey}
                    onChange={(e) => {
                      setOpenRouterKey(e.target.value);
                      if (!e.target.value.trim()) setOpenRouterOn429(false);
                    }}
                    placeholder="sk-or-… — required to use OpenRouter models"
                    className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
                    autoComplete="one-time-code"
                    data-1p-ignore
                    data-lpignore="true"
                  />
                  {openRouterKey && (
                    <button onClick={() => setShowOpenRouterKey(!showOpenRouterKey)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50 transition-colors">
                      {showOpenRouterKey ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}
                    </button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground mt-1.5">
                  Lets you choose any model (GPT, Claude, Grok, …) for recaps/features — type it as <code className="bg-secondary px-1 rounded">vendor/model</code> in any model dropdown. Get a key at{" "}
                  <a href="https://openrouter.ai/keys" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-0.5">
                    openrouter.ai/keys <ExternalLink className="w-3 h-3" />
                  </a>
                </p>
              </div>
              <div className="pt-3 border-t border-border space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-foreground">Gemini fallback</h3>
                    <p className="text-xs text-muted-foreground mt-0.5">Used when a selected native Gemini model returns 429 quota exhausted or 503 high demand. Podcast transcription also uses the enabled paid Gemini backup after an explicit HTTP 402 payment rejection; uncertain network failures and invalid transcripts never trigger another paid transcription.</p>
                  </div>
                  <span className="flex-shrink-0 rounded-full bg-secondary px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                    {geminiPaidOn429 && openRouterOn429
                      ? "Paid Gemini → OpenRouter"
                      : geminiPaidOn429 ? "Paid Gemini" : openRouterOn429 ? "OpenRouter" : "Off"}
                  </span>
                </div>

                <div className="divide-y divide-border border-y border-border">
                  <div className="flex items-start justify-between gap-4 py-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">Retry with paid Gemini</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Retries the same model with your paid Gemini key. Also works for native YouTube video.
                      </p>
                      {!geminiGroundingKey && <p className="text-xs text-amber-600 mt-1">Add a paid Gemini key above to enable this.</p>}
                    </div>
                    <Switch
                      checked={geminiPaidOn429}
                      disabled={!geminiGroundingKey}
                      onCheckedChange={setGeminiPaidOn429}
                      aria-label="Retry with paid Gemini on quota or high-demand errors"
                    />
                  </div>

                  <div className="py-3">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-foreground">Retry with OpenRouter</p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          Uses the model below after Gemini quota is exhausted or the model is temporarily overloaded. Provider-agnostic text and documents only.
                        </p>
                        {!openRouterKey && <p className="text-xs text-amber-600 mt-1">Add an OpenRouter key above to enable this.</p>}
                      </div>
                      <Switch
                        checked={openRouterOn429}
                        disabled={!openRouterKey}
                        onCheckedChange={(checked) => {
                          setOpenRouterOn429(checked);
                          if (checked && !openRouterFallbackModel.trim()) setOpenRouterFallbackModel("~deepseek/deepseek-v4-flash-latest");
                        }}
                        aria-label="Retry with OpenRouter on quota or high-demand errors"
                      />
                    </div>
                    {openRouterOn429 && (
                      <div className="mt-3 space-y-1.5">
                        <label className="text-xs font-medium text-muted-foreground">Backup model</label>
                        <input
                          type="text"
                          list="openrouter-fallback-models"
                          value={openRouterFallbackModel}
                          onChange={(e) => setOpenRouterFallbackModel(e.target.value)}
                          placeholder="~deepseek/deepseek-v4-flash-latest"
                          className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
                        />
                        <datalist id="openrouter-fallback-models">
                          {AVAILABLE_MODELS.filter((model) => model.value.includes("/")).map((model) => (
                            <option key={model.value} value={model.value}>{model.label}</option>
                          ))}
                        </datalist>
                      </div>
                    )}
                  </div>
                </div>

                <p className="text-[11px] text-muted-foreground">
                  On 429 or 503, the order when both are on is: main Gemini → paid Gemini → OpenRouter. Gemini podcast transcription (including Gemini Transcribe) and native YouTube video support the paid Gemini backup, but not the OpenRouter text-model backup. Scheduled work backs off only after the final compatible route also fails. A network timeout or publisher download error does not trigger a paid-key switch. OpenRouter never replaces features already configured with an OpenRouter model.
                </p>
              </div>
              <div id="firecrawl-key-settings" className="space-y-2 pt-3 border-t border-border scroll-mt-6">
                <div>
                  <label className="text-sm font-medium text-foreground mb-1 block">Firecrawl</label>
                  <p className="text-xs text-muted-foreground">Required for crawler feeds and any legacy RSS feed explicitly routed through Firecrawl. Every scrape uses your personal key; GoodBrief never uses a shared fallback. Scheduled work emails you if it cannot run because the key is missing.</p>
                </div>
                <div className="relative">
                  <input
                    type={showFirecrawlKey ? "text" : "password"}
                    value={firecrawlKey}
                    onChange={(e) => setFirecrawlKey(e.target.value)}
                    placeholder="fc-...your Firecrawl API key"
                    className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
                    autoComplete="one-time-code"
                    data-1p-ignore
                    data-lpignore="true"
                  />
                  {firecrawlKey && (
                    <button onClick={() => setShowFirecrawlKey(!showFirecrawlKey)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50 transition-colors">
                      {showFirecrawlKey ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground">Create an API key in the <a href="https://www.firecrawl.dev/app/api-keys" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-0.5">Firecrawl dashboard <ExternalLink className="w-3 h-3" /></a>. Saving a key does not create or enable a crawler by itself.</p>
              </div>
              <div id="brightdata-key-settings" className="space-y-2 pt-3 border-t border-border scroll-mt-6">
                <div>
                  <label className="text-sm font-medium text-foreground mb-1 block">Bright Data Web Unlocker</label>
                  <p className="text-xs text-muted-foreground">Required only for feeds or crawlers where you enable Bright Data proxy fetching. Every request is billed to your key; GoodBrief never uses a shared fallback.</p>
                </div>
                <div className="relative">
                  <input
                    type={showBrightDataKey ? "text" : "password"}
                    value={brightDataKey}
                    onChange={(e) => setBrightDataKey(e.target.value)}
                    placeholder="Your Bright Data API key"
                    className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
                    autoComplete="one-time-code"
                    data-1p-ignore
                    data-lpignore="true"
                  />
                  {brightDataKey && (
                    <button onClick={() => setShowBrightDataKey(!showBrightDataKey)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50 transition-colors">
                      {showBrightDataKey ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}
                    </button>
                  )}
                </div>
                {brightDataKey && (
                  <div>
                    <label className="text-[11px] font-medium text-muted-foreground block mb-1">Web Unlocker zone</label>
                    <input
                      type="text"
                      value={brightDataZone}
                      onChange={(e) => setBrightDataZone(e.target.value)}
                      placeholder="web_unlocker1"
                      className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
                    />
                  </div>
                )}
                <p className="text-[11px] text-muted-foreground">Create or copy an API token and zone in the <a href="https://brightdata.com/cp/zones" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-0.5">Bright Data control panel <ExternalLink className="w-3 h-3" /></a>. Saving a key does not enable proxying by itself.</p>
              </div>
              <div className="pt-2">
                <label className="text-sm font-medium text-foreground mb-1.5 block">YouTube Data API Key</label>
                <div className="relative">
                  <input
                    type={showYoutubeKey ? "text" : "password"}
                    value={youtubeKey}
                    onChange={(e) => setYoutubeKey(e.target.value)}
                    placeholder={youtubeKey ? "AIza..." : "Using system default — enter your own to override"}
                    className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
                  />
                  {youtubeKey && (
                    <button onClick={() => setShowYoutubeKey(!showYoutubeKey)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50 transition-colors">
                      {showYoutubeKey ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}
                    </button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground mt-1.5">
                  Override with your own key from{" "}
                  <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-0.5">
                    Google Cloud Console <ExternalLink className="w-3 h-3" />
                  </a>
                  {" "}— enable the YouTube Data API v3
                </p>
              </div>
              <div className="pt-2 border-t border-border space-y-3">
                <div className="flex items-center gap-2 pt-1">
                  <svg className="w-4 h-4 text-foreground" viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.748l7.73-8.835L1.254 2.25H8.08l4.259 5.632zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg>
                  <h3 className="text-sm font-semibold text-foreground">X Data API Bearer Token</h3>
                </div>
                <div className="relative">
                  <input
                    type={showXKey ? "text" : "password"}
                    value={xBearerKey}
                    onChange={(e) => setXBearerKey(e.target.value)}
                    placeholder="AAAA...your Bearer Token"
                    className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
                  />
                  {xBearerKey && (
                    <button onClick={() => setShowXKey(!showXKey)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50 transition-colors">
                      {showXKey ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}
                    </button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  Required for every X data request: News searches, account feeds, story-post loading, manual sync, and scheduled sync. GoodBrief never substitutes a shared X key. Get your bearer token from the{" "}
                  <a href="https://developer.x.com/en/portal/dashboard" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-0.5">
                    X Developer Portal <ExternalLink className="w-3 h-3" />
                  </a>
                  {" "}— your X project must have access to the endpoints you use and sufficient spend capacity. Stored privately in your profile and never exposed through MCP.
                </p>
              </div>

              <div id="podcast-stt-settings" className="space-y-3 pt-3 border-t border-border scroll-mt-6">
                <div>
                  <label className="text-sm font-medium text-foreground mb-1 block">Podcast Speech-to-Text</label>
                  <p className="text-xs text-muted-foreground">Transcribes followed podcast episodes with your own key. Direct xAI is recommended for URL-based word timestamps and diarization. Native Gemini and OpenRouter are supported alternatives.</p>
                </div>
                <div className="flex gap-2">
                  {(["xai", "gemini", "openrouter"] as const).map((provider) => (
                    <button key={provider} onClick={() => {
                      setPodcastSttProvider(provider);
                      setPodcastSttAutoSelected(null);
                      if (provider === "gemini" && podcastSttModel.includes("/")) setPodcastSttModel(DEFAULT_AI_MODEL);
                      if (provider === "openrouter" && !podcastSttModel.includes("/")) setPodcastSttModel("openai/gpt-4o-mini-transcribe");
                    }}
                      className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${podcastSttProvider === provider ? "bg-primary text-primary-foreground" : "bg-secondary text-muted-foreground"}`}>
                      {provider === "xai" ? "xAI direct" : provider === "gemini" ? "Gemini native" : "OpenRouter"}{podcastSttKeyAvailable(provider, { xai: xaiKey, gemini: geminiKey, openrouter: openRouterKey }) ? " ✓" : ""}
                    </button>
                  ))}
                </div>
                {podcastSttAutoSelected && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-400">
                    {podcastSttAutoSelected.from === "xai" ? "xAI" : podcastSttAutoSelected.from === "gemini" ? "Gemini" : "OpenRouter"} had no saved key, so {podcastSttAutoSelected.to === "xai" ? "xAI" : podcastSttAutoSelected.to === "gemini" ? "Gemini" : "OpenRouter"} was selected automatically. Save settings to keep this choice.
                  </p>
                )}
                {podcastSttProvider !== "xai" && (
                  <div className="space-y-1.5">
                    <label htmlFor="podcast-stt-model" className="text-xs font-medium">Transcription model</label>
                    <select id="podcast-stt-model" value={PODCAST_STT_MODELS[podcastSttProvider].some(m => m.id === podcastSttModel) ? podcastSttModel : "custom"}
                      onChange={e => setPodcastSttModel(e.target.value === "custom" ? "" : e.target.value)}
                      className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5">
                      {PODCAST_STT_MODELS[podcastSttProvider].map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                      <option value="custom">Custom model…</option>
                    </select>
                    <input value={podcastSttModel} onChange={(e) => setPodcastSttModel(e.target.value.trim())}
                      aria-label="Transcription model ID"
                      placeholder={podcastSttProvider === "gemini" ? DEFAULT_AI_MODEL : "openai/gpt-4o-mini-transcribe"}
                      className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono" />
                    <p className="text-xs text-muted-foreground">{podcastSttModelHelp(podcastSttProvider, podcastSttModel)}</p>
                    {podcastSttProvider === "openrouter" && <p className="text-xs text-muted-foreground">OpenRouter has upstream timeouts around 60 seconds and provider-dependent upload limits. Long episodes may fail; direct xAI is recommended for long-form podcasts. These choices are not a quality ranking.</p>}
                  </div>
                )}
                {(podcastSttProvider === "xai" || ttsProvider === "xai" || ttsProvider === "auto") && (
                  <div><label className="text-[11px] font-medium text-muted-foreground block mb-1">xAI API key</label><div className="relative">
                    <input type={showXaiKey ? "text" : "password"} value={xaiKey} onChange={(e) => setXaiKey(e.target.value)} placeholder="xai-… API key"
                      className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary font-mono" autoComplete="one-time-code" data-1p-ignore />
                    {xaiKey && <button onClick={() => setShowXaiKey(!showXaiKey)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50">{showXaiKey ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}</button>}
                  </div></div>
                )}
                <p className="text-[11px] text-muted-foreground">No shared GoodBrief key is ever used. A checkmark marks a saved compatible key; if the selected provider has no key, GoodBrief uses the first saved provider in this order: xAI, Gemini, OpenRouter. Direct xAI receives the original public RSS audio URL. Gemini temporarily uploads up to 200 MB through your native Files API and deletes the file after transcription. OpenRouter receives base64 audio, capped at 100 MB for OpenAI models and 25 MB for other models. Timestamp and speaker detail varies by model. The key-coverage test validates credentials; it does not test audio transcription.</p>
              </div>


            </div>

          ) : activeTab === "schedules" ? (
            /* ── Schedules overview ── */
            <div className="space-y-5">
              <p className="text-sm text-muted-foreground">All automated schedules — system-wide and your personalized ones.</p>

              {/* Run order info box */}
              <div className="flex gap-2.5 border-b border-border pb-4">
                <Info className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-xs font-medium text-foreground">How scheduling works</p>
                  <p className="text-[11px] text-muted-foreground/70">Every hour, the system syncs all feeds and then checks if any recaps are due based on your configured times below. Crawlers respect their own frequency settings (daily, weekly, etc.).</p>
                </div>
              </div>

              {/* System / fixed schedules */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <Clock className="w-3 h-3" /> System (Always On)
                </h3>
                {[
                  { icon: "📡", label: "Feed, YouTube & Podcast Sync", desc: "Every hour at :00 — podcast RSS ingestion is fast and does not wait for transcription" },
                  { icon: "🎙️", label: "Podcast Transcription Queue", desc: "Every hour at :20 — up to two auto-enabled shows process in parallel using each user's own keys" },
                  { icon: "𝕏", label: "X Feeds & News Stories", desc: "Every hour — timeline feeds and news searches" },
                  { icon: "✉️", label: "Newsletter Ingestion", desc: "Real-time — processed as emails arrive" },
                  { icon: "📊", label: "Followed story checks", desc: "Hourly dispatcher — each active story follows its saved schedule, source policy and publication rules" },
                ].map(item => (
                  <div key={item.label} className="flex items-center gap-3 py-3 border-b border-border">
                    <span className="text-base flex-shrink-0">{item.icon}</span>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium">{item.label}</p>
                      <p className="text-xs text-muted-foreground flex items-center gap-1">
                        <Clock className="w-3 h-3" />{item.desc}
                      </p>
                    </div>
                    <span className="text-xs text-muted-foreground bg-secondary px-2 py-0.5 rounded-full flex-shrink-0">Fixed</span>
                  </div>
                ))}
              </div>

              {/* Built-in digests */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <Newspaper className="w-3 h-3" /> Scheduled News Recaps
                </h3>
                <p className="text-[11px] text-muted-foreground/70 -mt-1">Morning, evening, and topical summaries across eligible sources. Checked hourly and run at their configured schedule.</p>
                {builtInRecaps(zone).map((recap) => {
                  const config = recaps[recap.id] || { enabled: recap.defaultEnabled };
                  const schedule = (config.schedule ?? { hour: recap.id === "morning" ? 7 : recap.id === "evening" ? 17 : 14, days: legacyRecapFor(recap.id)?.days ?? [] });
                  return (
                    <div key={recap.id} className="flex items-center gap-3 py-3 border-b border-border">
                      <div className={`w-2 h-2 rounded-full flex-shrink-0 ${config.enabled ? "bg-primary" : "bg-muted-foreground/30"}`} />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium">{recap.label}</p>
                        <p className="text-xs text-muted-foreground flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {config.enabled ? formatSchedule(schedule, zone) : "Disabled"}
                        </p>
                      </div>
                      <button
                        onClick={() => setActiveTab("recaps")}
                        className="text-xs text-primary hover:underline flex-shrink-0"
                      >
                        Edit
                      </button>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center gap-3 py-3 border-b border-border">
                <div className={`w-2 h-2 rounded-full ${podcastEpisodeRecap.enabled ? "bg-primary" : "bg-muted-foreground/30"}`} />
                <div className="flex-1"><p className="text-sm font-medium">🎙️ Podcast Episode Briefs</p><p className="text-xs text-muted-foreground">Event-driven after transcription · {podcastEpisodeRecap.enabled ? "Enabled" : "Disabled"}</p></div>
                <button onClick={() => setActiveTab("recaps")} className="text-xs text-primary hover:underline">Edit</button>
              </div>

              {/* Custom recap schedules */}
              {Object.entries(recaps).filter(([, v]) => v.isCustom).length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <Sparkles className="w-3 h-3" /> Custom Recaps
                  </h3>
                  {Object.entries(recaps).filter(([, v]) => v.isCustom).map(([id, config]) => {
                    const schedule = config.schedule ?? { hour: 8, days: [] };
                    return (
                      <div key={id} className="flex items-center gap-3 py-3 border-b border-border">
                        <div className={`w-2 h-2 rounded-full flex-shrink-0 ${config.enabled ? "bg-primary" : "bg-muted-foreground/30"}`} />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium">{config.label || id}</p>
                          <p className="text-xs text-muted-foreground flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {config.enabled ? formatSchedule(schedule, zone) : "Disabled"}
                          </p>
                        </div>
                        <button onClick={() => setActiveTab("recaps")} className="text-xs text-primary hover:underline flex-shrink-0">Edit</button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Active crawlers */}
              {feeds.filter(f => f.feedType === "crawler" && !f.extractionConfig?.paused).length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <Globe className="w-3 h-3" /> Web Crawlers
                  </h3>
                  {feeds.filter(f => f.feedType === "crawler" && !f.extractionConfig?.paused).map(f => {
                    const cfg = (f.extractionConfig || {}) as Partial<ScheduleConfig> & { schedule?: ScheduleConfig["frequency"] };
                    const schedCfg: ScheduleConfig = cfg.frequency
                      ? cfg as ScheduleConfig
                      : { ...DEFAULT_SCHEDULE, frequency: cfg.schedule || "daily", hour: cfg.hour ?? 8 };
                    return (
                      <div key={f.id} className="flex items-center gap-3 py-3 border-b border-border">
                        <span className="text-base flex-shrink-0">🕷️</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">{f.title}</p>
                          <p className="text-xs text-muted-foreground flex items-center gap-1 truncate">
                            <Clock className="w-3 h-3 flex-shrink-0" />
                            {formatScheduleConfig(schedCfg)}
                          </p>
                        </div>
                        {onOpenManager && (
                          <button
                            onClick={() => { onClose(); onOpenManager("crawler"); }}
                            className="text-xs text-primary hover:underline flex-shrink-0"
                          >
                            Edit
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Followed Stories with auto-enrich */}
              {stories.filter(s => s.autoEnrichSchedule).length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <Sparkles className="w-3 h-3" /> Followed Stories
                  </h3>
                  {stories.filter(s => s.autoEnrichSchedule).map(s => {
                    const schedLabel = formatStorySchedule(s.autoEnrichSchedule, zone);
                    return (
                      <div key={s.id} className="flex items-center gap-3 py-3 border-b border-border">
                        <span className="text-base flex-shrink-0">{s.icon}</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">{s.name}</p>
                          <p className="text-xs text-muted-foreground flex items-center gap-1 truncate">
                            <Clock className="w-3 h-3 flex-shrink-0" />
                            {s.archived ? "Paused · " : ""}{schedLabel}
                            {s.lastEnrichedAt && (
                              <span className="ml-1 opacity-60">· last successful check {new Date(s.lastEnrichedAt).toLocaleDateString(undefined, { timeZone })}</span>
                            )}
                          </p>
                        </div>
                        <a href={`/?story=${s.id}`} className="text-xs text-primary shrink-0">Open story</a>
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="border-t border-border pt-3 text-xs text-muted-foreground space-y-1">
                <p>Followed stories have their own Monitoring controls: sources, schedule, report criteria, model overrides, and whether published updates appear in All Articles or news recaps.</p>
                <a href="/?panel=stories" className="text-primary">Manage followed stories</a>
              </div>
            </div>

          ) : activeTab === "recaps" ? (
            <div className="space-y-4">
              <RecapSectionsLink />

              <div className="border-b border-border pb-4">
                <div className="flex items-start gap-3">
                  <Languages className="w-4 h-4 text-primary mt-0.5 flex-shrink-0" />
                  <div className="flex-1 min-w-0 space-y-2">
                    <div>
                      <label htmlFor="recap-output-language" className="text-sm font-medium">Recap output language</label>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Added as a mandatory final instruction after your editable prompts for scheduled and custom news recaps, YouTube Episode Briefs, Podcast Episode Briefs, and followed-story reports.
                      </p>
                    </div>
                    <select
                      id="recap-output-language"
                      value={recapOutputLanguage}
                      onChange={(event) => setRecapOutputLanguage(event.target.value)}
                      className="w-full sm:w-56 rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary/30"
                    >
                      {recapOutputLanguages.map((language) => (
                        <option key={language.code} value={language.code}>{language.label}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Built-in recaps */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Scheduled Recaps</h3>
                {builtInRecaps(zone).map((recap) => {
                  const config = recaps[recap.id] || { enabled: recap.defaultEnabled, customPrompt: "", schedule: DEFAULT_SCHEDULES[recap.id] };
                  const schedule = config.schedule ?? DEFAULT_SCHEDULES[recap.id];
                  const isExpanded = expandedRecap === recap.id;
                  const hasCustomPrompt = config.customPrompt && config.customPrompt.trim().length > 0;
                  const recapDefaultModel = modelDefaults[recap.id] || modelDefaults.digest || DEFAULT_AI_MODEL;
                  const currentModel = models[recap.id] || recapDefaultModel;
                  return (
                    <div key={recap.id} className="border-b border-border overflow-hidden">
                      <div className="flex items-center gap-3 px-4 py-3">
                        <Switch
                          checked={config.enabled}
                          onCheckedChange={(checked) =>
                            setRecaps((prev) => ({ ...prev, [recap.id]: { ...config, enabled: checked } }))
                          }
                        />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium">{recap.label}</p>
                          <p className="text-xs text-muted-foreground flex items-center gap-1">
                            <Clock className="w-3 h-3 inline" />
                            {formatSchedule(schedule, zone)}
                          </p>
                        </div>
                        {config.enabled && (
                          <button
                            onClick={(e) => { e.stopPropagation(); runRecapNow(recap.id, recap.label); }}
                            disabled={!!runningRecap}
                            title="Generate test · Scheduled recap is unaffected"
                            aria-label={`Generate test for ${recap.label}`}
                            className="p-1.5 rounded hover:bg-secondary transition-colors flex-shrink-0 text-primary disabled:opacity-50"
                          >
                            {runningRecap === recap.id
                              ? <Loader2 className="w-4 h-4 animate-spin" />
                              : <Play className="w-4 h-4" />}
                          </button>
                        )}
                        <button
                          onClick={() => setExpandedRecap(isExpanded ? null : recap.id)}
                          aria-label={`${recap.label} settings`}
                          aria-expanded={isExpanded}
                          className="p-1.5 rounded hover:bg-secondary transition-colors flex-shrink-0"
                        >
                          {isExpanded ? <ChevronDown className="w-4 h-4 text-muted-foreground" /> : <ChevronRight className="w-4 h-4 text-muted-foreground" />}
                        </button>
                      </div>
                      {isExpanded && (
                        <div className="px-4 pb-4 space-y-4 border-t border-border pt-3">
                          <p className="text-xs text-muted-foreground">{recap.description}</p>

                          {/* Email delivery toggle */}
                          <div className="flex items-center justify-between py-1">
                            <div className="flex items-center gap-2">
                              <Mail className="w-3.5 h-3.5 text-muted-foreground" />
                              <span className="text-xs font-medium">Send by email</span>
                            </div>
                            <Switch
                              checked={!!config.emailEnabled}
                              onCheckedChange={(checked) =>
                                setRecaps((prev) => ({ ...prev, [recap.id]: { ...config, emailEnabled: checked } }))
                              }
                            />
                          </div>

                          <div className="flex items-start justify-between gap-4 py-1">
                            <div className="space-y-1">
                              <label htmlFor={`recap-deduplicate-${recap.id}`} className="text-xs font-medium cursor-pointer">Skip news already covered</label>
                              <p id={`recap-deduplicate-help-${recap.id}`} className="text-xs text-muted-foreground max-w-prose">
                                Compare with your two latest morning/evening recaps from the past 72 hours. Skip unchanged news; mark meaningful follow-ups as updates. Adds previous recap text to the AI input, not another AI call. Off by default.
                              </p>
                            </div>
                            <Switch
                              id={`recap-deduplicate-${recap.id}`}
                              aria-describedby={`recap-deduplicate-help-${recap.id}`}
                              checked={config.deduplicate === true}
                              onCheckedChange={(checked) =>
                                setRecaps((prev) => ({ ...prev, [recap.id]: { ...config, deduplicate: checked } }))
                              }
                            />
                          </div>

                          {/* Weather & Stock extras — only for morning/evening */}
                          {(recap.id === "morning" || recap.id === "evening") && (() => {
                            const extras = recapExtras[recap.id as "morning" | "evening"] || {};
                            const weatherCfg = extras.weather || { enabled: false, locations: "all" as const };
                            const stocksCfg = extras.stocks || { enabled: false, tickers: "all" as const };
                            const updateExtras = (patch: Partial<RecapExtras>) => {
                              setRecapExtras((prev) => ({
                                ...prev,
                                [recap.id]: { ...extras, ...patch },
                              }));
                            };
                            return (
                              <div className="border-t border-border pt-3 space-y-3">
                                <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Data Sections</label>
                                <p className="text-xs text-muted-foreground">Append programmatic weather/stock data after the AI recap.</p>
                                <div className="space-y-2">
                                  <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2">
                                      <Sun className="w-3.5 h-3.5 text-amber-500" />
                                      <span className="text-xs font-medium">Weather forecast</span>
                                    </div>
                                    <Switch checked={!!weatherCfg.enabled} onCheckedChange={(checked) => updateExtras({ weather: { ...weatherCfg, enabled: checked } })} />
                                  </div>
                                  {weatherCfg.enabled && (
                                    <div className="pl-6 space-y-2">
                                      {weatherLocations.length === 0 ? (
                                        <p className="text-xs text-muted-foreground italic">No weather locations configured. Add them in the sidebar weather widget.</p>
                                      ) : (
                                        <>
                                          <div className="flex items-center gap-3">
                                            <label className="text-xs text-muted-foreground">Locations:</label>
                                            <select className="text-xs bg-secondary rounded px-2 py-1 outline-none" value={weatherCfg.locations === "all" ? "all" : "custom"} onChange={(e) => updateExtras({ weather: { ...weatherCfg, locations: e.target.value === "all" ? "all" : [] } })}>
                                              <option value="all">All ({weatherLocations.length})</option>
                                              <option value="custom">Select…</option>
                                            </select>
                                          </div>
                                          {weatherCfg.locations !== "all" && (
                                            <div className="flex flex-wrap gap-1.5">
                                              {weatherLocations.map((loc) => {
                                                const selected = Array.isArray(weatherCfg.locations) && weatherCfg.locations.includes(loc.id);
                                                return (
                                                  <button key={loc.id} onClick={() => {
                                                    const current = Array.isArray(weatherCfg.locations) ? weatherCfg.locations : [];
                                                    const next = selected ? current.filter((id) => id !== loc.id) : [...current, loc.id];
                                                    updateExtras({ weather: { ...weatherCfg, locations: next } });
                                                  }} className={`text-xs px-2 py-0.5 rounded-full border transition-colors ${selected ? "bg-primary/15 border-primary text-primary" : "border-border text-muted-foreground hover:border-foreground/30"}`}>
                                                    {loc.city}
                                                  </button>
                                                );
                                              })}
                                            </div>
                                          )}
                                          <div className="flex items-center gap-3">
                                            <label className="text-xs text-muted-foreground">Forecast days:</label>
                                            <select className="text-xs bg-secondary rounded px-2 py-1 outline-none" value={weatherCfg.forecastDays ?? 3} onChange={(e) => updateExtras({ weather: { ...weatherCfg, forecastDays: parseInt(e.target.value) } })}>
                                              {[1, 2, 3, 5, 7].map((d) => (<option key={d} value={d}>{d} day{d > 1 ? "s" : ""}</option>))}
                                            </select>
                                          </div>
                                          <div className="space-y-1">
                                            <label className="text-xs text-muted-foreground">Extra metrics:</label>
                                            <div className="flex flex-wrap gap-1.5">
                                              {([
                                                { key: "sunshine" as WeatherMetric, label: "☀️ Sunshine hours" },
                                                { key: "precipitation" as WeatherMetric, label: "🌧️ Precipitation" },
                                                { key: "wind" as WeatherMetric, label: "💨 Wind" },
                                                { key: "uv" as WeatherMetric, label: "🔆 UV index" },
                                                { key: "waterTemp" as WeatherMetric, label: "🌊 Water temp" },
                                              ]).map(({ key, label }) => {
                                                const metrics = weatherCfg.metrics || [];
                                                const selected = metrics.includes(key);
                                                return (
                                                  <button key={key} onClick={() => {
                                                    const next = selected ? metrics.filter((m) => m !== key) : [...metrics, key];
                                                    updateExtras({ weather: { ...weatherCfg, metrics: next } });
                                                  }} className={`text-xs px-2 py-0.5 rounded-full border transition-colors ${selected ? "bg-primary/15 border-primary text-primary" : "border-border text-muted-foreground hover:border-foreground/30"}`}>
                                                    {label}
                                                  </button>
                                                );
                                              })}
                                            </div>
                                          </div>
                                          {(weatherCfg.metrics || []).includes("waterTemp") && (
                                            <p className="text-[10px] text-muted-foreground/70">Water temp source is configured per location in the Weather widget settings (left sidebar).</p>
                                          )}
                                        </>
                                      )}
                                    </div>
                                  )}
                                </div>
                                <div className="space-y-2">
                                  <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2">
                                      <TrendingUp className="w-3.5 h-3.5 text-emerald-500" />
                                      <span className="text-xs font-medium">Market data</span>
                                    </div>
                                    <Switch checked={!!stocksCfg.enabled} onCheckedChange={(checked) => updateExtras({ stocks: { ...stocksCfg, enabled: checked } })} />
                                  </div>
                                  {stocksCfg.enabled && (
                                    <div className="pl-6 space-y-2">
                                      {marketTickers.length === 0 ? (
                                        <p className="text-xs text-muted-foreground italic">No tickers configured. Add them in the sidebar market widget.</p>
                                      ) : (
                                        <>
                                          <div className="flex items-center gap-3">
                                            <label className="text-xs text-muted-foreground">Tickers:</label>
                                            <select className="text-xs bg-secondary rounded px-2 py-1 outline-none" value={stocksCfg.tickers === "all" ? "all" : "custom"} onChange={(e) => updateExtras({ stocks: { ...stocksCfg, tickers: e.target.value === "all" ? "all" : [] } })}>
                                              <option value="all">All ({marketTickers.length})</option>
                                              <option value="custom">Select…</option>
                                            </select>
                                          </div>
                                          {stocksCfg.tickers !== "all" && (
                                            <div className="flex flex-wrap gap-1.5">
                                              {marketTickers.map((t) => {
                                                const selected = Array.isArray(stocksCfg.tickers) && stocksCfg.tickers.includes(t.symbol);
                                                return (
                                                  <button key={t.symbol} onClick={() => {
                                                    const current = Array.isArray(stocksCfg.tickers) ? stocksCfg.tickers : [];
                                                    const next = selected ? current.filter((s) => s !== t.symbol) : [...current, t.symbol];
                                                    updateExtras({ stocks: { ...stocksCfg, tickers: next } });
                                                  }} className={`text-xs px-2 py-0.5 rounded-full border transition-colors ${selected ? "bg-primary/15 border-primary text-primary" : "border-border text-muted-foreground hover:border-foreground/30"}`}>
                                                    {t.label || t.symbol}
                                                  </button>
                                                );
                                              })}
                                            </div>
                                          )}
                                          <div className="flex items-center gap-3">
                                            <label className="text-xs text-muted-foreground">Timeframe:</label>
                                            <div className="flex gap-1">
                                              {(["1d", "1w", "ytd", "5y"] as StockTimeframe[]).map((tf) => (
                                                <button key={tf} onClick={() => updateExtras({ stocks: { ...stocksCfg, timeframe: tf } })} className={`text-xs px-2 py-0.5 rounded border transition-colors ${(stocksCfg.timeframe || "1d") === tf ? "bg-primary/15 border-primary text-primary" : "border-border text-muted-foreground hover:border-foreground/30"}`}>
                                                  {tf.toUpperCase()}
                                                </button>
                                              ))}
                                            </div>
                                          </div>
                                          <div className="flex items-center gap-3">
                                            <label className="text-xs text-muted-foreground">2nd timeframe:</label>
                                            <div className="flex gap-1">
                                              <button onClick={() => updateExtras({ stocks: { ...stocksCfg, timeframe2: null } })} className={`text-xs px-2 py-0.5 rounded border transition-colors ${!stocksCfg.timeframe2 ? "bg-primary/15 border-primary text-primary" : "border-border text-muted-foreground hover:border-foreground/30"}`}>None</button>
                                              {(["1d", "1w", "ytd", "5y"] as StockTimeframe[]).filter((tf) => tf !== (stocksCfg.timeframe || "1d")).map((tf) => (
                                                <button key={tf} onClick={() => updateExtras({ stocks: { ...stocksCfg, timeframe2: tf } })} className={`text-xs px-2 py-0.5 rounded border transition-colors ${stocksCfg.timeframe2 === tf ? "bg-primary/15 border-primary text-primary" : "border-border text-muted-foreground hover:border-foreground/30"}`}>
                                                  {tf.toUpperCase()}
                                                </button>
                                              ))}
                                            </div>
                                          </div>
                                        </>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })()}

                          {/* Schedule */}
                          <div className="border-t border-border pt-3 space-y-3">
                            <div className="flex items-center justify-between">
                              <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Schedule</label>
                              {JSON.stringify(schedule) !== JSON.stringify(DEFAULT_SCHEDULES[recap.id]) && (
                                <button
                                  onClick={() => setRecaps((prev) => ({ ...prev, [recap.id]: { ...config, schedule: DEFAULT_SCHEDULES[recap.id] } }))}
                                  className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                                >
                                  <RotateCcw className="w-3 h-3" /> Reset
                                </button>
                              )}
                            </div>
                            <RecapSchedulePicker
                              value={schedule}
                              onChange={(s) => setRecaps((prev) => ({ ...prev, [recap.id]: { ...config, schedule: s } }))}
                            />
                          </div>

                          {/* Model selector */}
                          <div>
                            <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block mb-1.5">AI Model</label>
                            <ModelSelect
                              value={currentModel}
                              featureId={recap.id}
                              defaultModel={recapDefaultModel}
                              onChange={(v) => setModels((prev) => ({ ...prev, [recap.id]: v }))}
                            />
                          </div>

                          {/* Prompt editor */}
                          <div>
                            <div className="flex items-center justify-between mb-1.5">
                              <div className="flex items-center gap-2">
                                <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                  Prompt
                                </label>
                                <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${hasCustomPrompt ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"}`}>
                                  {hasCustomPrompt ? "Custom" : "Default"}
                                </span>
                              </div>
                              {hasCustomPrompt && (
                                <button
                                  onClick={() => setRecaps((prev) => ({ ...prev, [recap.id]: { ...config, customPrompt: "" } }))}
                                  className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                                >
                                  <RotateCcw className="w-3 h-3" /> Reset to default
                                </button>
                              )}
                            </div>
                            <textarea
                              value={config.customPrompt && config.customPrompt.trim() ? config.customPrompt : (promptDefaults[recap.id] || "")}
                              onChange={(e) => {
                                const val = e.target.value;
                                const defaultVal = promptDefaults[recap.id] || "";
                                setRecaps((prev) => ({
                                  ...prev,
                                  [recap.id]: { ...config, customPrompt: val === defaultVal ? "" : val },
                                }));
                              }}
                              rows={10}
                              className="w-full text-xs bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono resize-y leading-relaxed"
                            />
                            {!hasCustomPrompt && (
                              <p className="text-xs text-muted-foreground mt-1">Edit to customize. Reset button restores the default.</p>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* ── 24-hour coverage timeline (morning + evening) ── */}
              {(() => {
                const morningCfg = recaps["morning"];
                const eveningCfg = recaps["evening"];
                const morningEnabled = morningCfg?.enabled ?? true;
                const eveningEnabled = eveningCfg?.enabled ?? true;
                const morningHour = morningCfg?.schedule?.hour ?? 7;
                const eveningHour = eveningCfg?.schedule?.hour ?? 17;
                type Segment = { start: number; end: number; label: string; color: string; textColor: string };
                const segments: Segment[] = [];
                if (morningEnabled && eveningEnabled) {
                  segments.push({ start: morningHour, end: eveningHour, label: "🌙 Evening", color: "bg-primary/20", textColor: "text-primary" });
                  segments.push({ start: eveningHour, end: 24, label: "", color: "bg-foreground/10", textColor: "text-foreground" });
                  segments.push({ start: 0, end: morningHour, label: "☀️ Morning", color: "bg-foreground/10", textColor: "text-foreground" });
                } else if (morningEnabled && !eveningEnabled) {
                  segments.push({ start: 0, end: 24, label: "☀️ Morning (full day)", color: "bg-foreground/10", textColor: "text-foreground" });
                } else if (!morningEnabled && eveningEnabled) {
                  segments.push({ start: 0, end: 24, label: "🌙 Evening (full day)", color: "bg-primary/20", textColor: "text-primary" });
                }
                const hourToPercent = (h: number) => (h / 24) * 100;
                const tickHours = [0, 6, 12, 18, 24];
                const isIndependent = (recaps["morning"]?.periodMode || "default") === "since_last_run";
                const eDays = eveningCfg?.schedule?.days ?? [];
                const weekendsSkipped = eDays.length === 5 && [1, 2, 3, 4, 5].every(d => eDays.includes(d));
                return (
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                      <Clock className="w-3 h-3" /> 24-hour Coverage
                      {!morningEnabled && !eveningEnabled && (
                        <span className="text-destructive font-normal normal-case">— No recaps enabled</span>
                      )}
                    </h3>
                    <div className="rounded-xl border border-border p-4 space-y-3 bg-secondary/10">
                    {/* Bar */}
                    <div className="relative h-8 rounded-lg bg-secondary overflow-hidden">
                      {segments.map((seg, i) => (
                        <div
                          key={i}
                          className={`absolute top-0 h-full ${seg.color} flex items-center justify-center overflow-hidden`}
                          style={{ left: `${hourToPercent(seg.start)}%`, width: `${hourToPercent(seg.end - seg.start)}%` }}
                        >
                          {seg.label && (seg.end - seg.start) >= 3 && (
                            <span className={`text-[10px] font-semibold ${seg.textColor} whitespace-nowrap px-1`}>{seg.label}</span>
                          )}
                        </div>
                      ))}
                      {morningEnabled && (
                        <div className="absolute top-0 h-full w-0.5 bg-foreground/40" style={{ left: `${hourToPercent(morningHour)}%` }} title={`Morning at ${morningHour}:00`} />
                      )}
                      {eveningEnabled && (
                        <div className="absolute top-0 h-full w-0.5 bg-primary/60" style={{ left: `${hourToPercent(eveningHour)}%` }} title={`Evening at ${eveningHour}:00`} />
                      )}
                    </div>
                    {/* Hour ticks */}
                    <div className="relative h-4">
                      {tickHours.map(h => (
                        <span key={h} className="absolute text-[10px] text-muted-foreground/70 -translate-x-1/2" style={{ left: `${hourToPercent(h)}%` }}>
                          {h === 24 ? "24" : `${h}h`}
                        </span>
                      ))}
                    </div>
                    {/* Legend */}
                    <div className="flex flex-wrap gap-3 pt-0.5">
                      {morningEnabled ? (
                        <div className="flex items-center gap-1.5 text-xs">
                          <div className="w-3 h-3 rounded-sm bg-foreground/15 border border-foreground/20" />
                          <span className="text-muted-foreground">
                            ☀️ Morning — covers{" "}
                            <span className="font-medium text-foreground">
                              {isIndependent
                                ? `since last morning (${morningHour}:00 yesterday)`
                                : eveningEnabled
                                  ? weekendsSkipped
                                    ? `${eveningHour}:00 → ${morningHour}:00 (24h on Sat & Sun)`
                                    : `${eveningHour}:00 yesterday → ${morningHour}:00`
                                  : `24h back from ${morningHour}:00`}
                            </span>
                          </span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground/50">
                          <div className="w-3 h-3 rounded-sm bg-secondary border border-border" />
                          <span>☀️ Morning — disabled</span>
                        </div>
                      )}
                      {eveningEnabled ? (
                        <div className="flex items-center gap-1.5 text-xs">
                          <div className="w-3 h-3 rounded-sm bg-primary/20 border border-primary/30" />
                          <span className="text-muted-foreground">
                            🌙 Evening — covers{" "}
                            <span className="font-medium text-foreground">
                              {isIndependent
                                ? `since last evening (${eveningHour}:00 yesterday)`
                                : morningEnabled
                                  ? weekendsSkipped
                                    ? `${morningHour}:00 → ${eveningHour}:00 (Mon–Fri only)`
                                    : `${morningHour}:00 → ${eveningHour}:00`
                                  : `24h back from ${eveningHour}:00`}
                            </span>
                          </span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground/50">
                          <div className="w-3 h-3 rounded-sm bg-secondary border border-border" />
                          <span>🌙 Evening — disabled</span>
                        </div>
                      )}
                    </div>
                    <p className="text-[11px] text-muted-foreground/70">
                      Windows count when an article <span className="font-medium text-foreground/80">arrived in GoodBrief</span>, not when the source published it. Slow-syncing sources (e.g. daily proxied feeds like NetCarShow) land in the recap after their sync — nothing is skipped for arriving late. Articles published more than 7 days ago are never included.
                    </p>
                    {morningEnabled && eveningEnabled && (
                      <div className="border-t border-border pt-2 space-y-2">
                        <p className="text-[11px] text-muted-foreground/70">
                          Together they cover the full 24h with no gaps or overlaps. Set each recap's time and days below — to skip evening on weekends, just deselect Sat &amp; Sun in the Evening recap's day picker and morning auto-extends to 24h.
                        </p>
                        <div className="flex items-center gap-2">
                          <label className="text-[11px] text-muted-foreground">Coverage mode:</label>
                          <select
                            className="text-xs bg-secondary rounded px-2 py-1 outline-none"
                            value={recaps["morning"]?.periodMode || "default"}
                            onChange={(e) => {
                              const mode = e.target.value as "default" | "since_last_run";
                              setRecaps((prev) => ({
                                ...prev,
                                morning: { ...prev["morning"], enabled: prev["morning"]?.enabled ?? true, emailEnabled: prev["morning"]?.emailEnabled ?? true, periodMode: mode },
                                evening: { ...prev["evening"], enabled: prev["evening"]?.enabled ?? true, emailEnabled: prev["evening"]?.emailEnabled ?? true, periodMode: mode },
                              }));
                            }}
                          >
                            <option value="default">Paired — morning + evening split the day</option>
                            <option value="since_last_run">Independent — each covers since its own last scheduled run</option>
                          </select>
                        </div>
                      </div>
                    )}
                    {(!morningEnabled || !eveningEnabled) && (morningEnabled || eveningEnabled) && (
                      <p className="text-[11px] text-muted-foreground/70 border-t border-border pt-2">
                        One recap disabled — the active one covers the full 24h automatically.
                      </p>
                    )}
                    </div>
                  </div>
                );
              })()}

              {/* Dedicated Episode Briefs — event-driven, not scheduled news recaps. */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Dedicated Episode Briefs · Event-Driven</h3>
                <p className="text-[11px] text-muted-foreground/70 -mt-1">One in-depth brief about a single video or podcast episode. These are separate from scheduled news recaps.</p>
                <div className="border-b border-border overflow-hidden">
                  <div className="flex items-center gap-3 px-4 py-3">
                    <Switch
                      checked={youtubeEpisodeRecap.enabled}
                      onCheckedChange={(checked) =>
                        setYoutubeEpisodeRecap((prev) => ({ ...prev, enabled: checked }))
                      }
                    />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium flex items-center gap-1.5">
                        <Youtube className="w-3.5 h-3.5 text-chart-2" />
                        🎬 YouTube Episode Briefs
                      </p>
                      <p className="text-xs text-muted-foreground">Standalone single-video brief, generated when the video is summarized</p>
                    </div>
                    <button
                      onClick={() => setYoutubeEpisodeExpanded(!youtubeEpisodeExpanded)}
                      className="p-1.5 rounded hover:bg-secondary transition-colors flex-shrink-0"
                    >
                      {youtubeEpisodeExpanded ? <ChevronDown className="w-4 h-4 text-muted-foreground" /> : <ChevronRight className="w-4 h-4 text-muted-foreground" />}
                    </button>
                  </div>
                  {youtubeEpisodeExpanded && (() => {
                    const hasYtCustom = !!(youtubeEpisodeRecap.customPrompt && youtubeEpisodeRecap.customPrompt.trim());
                    return (
                    <div className="px-4 pb-4 space-y-3 border-t border-border pt-3">
                      <p className="text-xs text-muted-foreground">
                        Each time a YouTube video is summarized, the same content is saved as a standalone Episode Brief in What's New. No reprocessing — content is shared with the episode summary.
                      </p>
                      <div className="flex items-center justify-between py-1">
                        <div className="flex items-center gap-2">
                          <Mail className="w-3.5 h-3.5 text-muted-foreground" />
                          <span className="text-xs font-medium">Send by email</span>
                        </div>
                        <Switch
                          checked={!!youtubeEpisodeRecap.emailEnabled}
                          onCheckedChange={(checked) =>
                            setYoutubeEpisodeRecap((prev) => ({ ...prev, emailEnabled: checked }))
                          }
                        />
                      </div>
                      {/* Model selector */}
                      <div>
                        <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block mb-1.5">AI Model</label>
                        <ModelSelect
                          value={models["youtube_summary"] || modelDefaults.youtube_summary || DEFAULT_AI_MODEL}
                          featureId="youtube_summary"
                          defaultModel={modelDefaults.youtube_summary || DEFAULT_AI_MODEL}
                          onChange={(v) => setModels((prev) => ({ ...prev, youtube_summary: v }))}
                        />
                      </div>
                      {/* Prompt editor */}
                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <div className="flex items-center gap-2">
                            <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                              Episode Brief prompt
                            </label>
                            <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${hasYtCustom ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"}`}>
                              {hasYtCustom ? "Custom" : "Default"}
                            </span>
                          </div>
                          {hasYtCustom && (
                            <button
                              onClick={() => setYoutubeEpisodeRecap((prev) => ({ ...prev, customPrompt: "" }))}
                              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                            >
                              <RotateCcw className="w-3 h-3" /> Reset to default
                            </button>
                          )}
                        </div>
                        <textarea
                          value={hasYtCustom ? youtubeEpisodeRecap.customPrompt! : (promptDefaults.youtube_episode || "")}
                          onChange={(e) => {
                            const val = e.target.value;
                            const defaultVal = promptDefaults.youtube_episode || "";
                            setYoutubeEpisodeRecap((prev) => ({
                              ...prev,
                              customPrompt: val === defaultVal ? "" : val,
                            }));
                          }}
                          rows={10}
                          className="w-full text-xs bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono resize-y leading-relaxed"
                        />
                        <p className="text-xs text-muted-foreground mt-1">Used only for the dedicated single-video brief. Scheduled news recap focus is configured separately.</p>
                      </div>
                    </div>
                    );
                  })()}
                </div>
              </div>

              {/* Podcast Episode Briefs — same event-driven group as YouTube */}
              <div className="space-y-2">
                <div className="border-b border-border overflow-hidden">
                  <div className="flex items-center gap-3 px-4 py-3">
                    <Switch checked={podcastEpisodeRecap.enabled} onCheckedChange={(checked) => setPodcastEpisodeRecap((prev) => ({ ...prev, enabled: checked }))} />
                    <div className="flex-1 min-w-0"><p className="text-sm font-medium flex items-center gap-1.5"><Podcast className="w-3.5 h-3.5 text-primary" />🎙️ Podcast Episode Briefs</p><p className="text-xs text-muted-foreground">Controls automatic transcription/summarization and standalone single-episode briefs; manual processing still works. Separate from scheduled news recaps.</p></div>
                    <button onClick={() => setPodcastEpisodeExpanded(!podcastEpisodeExpanded)} className="p-1.5 rounded hover:bg-secondary">{podcastEpisodeExpanded ? <ChevronDown className="w-4 h-4 text-muted-foreground" /> : <ChevronRight className="w-4 h-4 text-muted-foreground" />}</button>
                  </div>
                  {podcastEpisodeExpanded && (() => {
                    const hasCustom = !!podcastEpisodeRecap.customPrompt?.trim();
                    return <div className="px-4 pb-4 space-y-3 border-t border-border pt-3">
                      <div className="text-xs text-muted-foreground space-y-1">
                        <p><b className="text-foreground">BYOK only.</b> STT uses {podcastSttProvider === "xai" ? "your xAI key" : podcastSttProvider === "gemini" ? `your native Gemini key (${podcastSttModel})` : `your OpenRouter key (${podcastSttModel})`}; speaker naming and recap use the selected text model below. <button type="button" onClick={openPodcastSttSettings} className="text-primary hover:underline font-medium">Change STT provider/model</button></p>
                        <p>The complete transcript, processing metadata, and whatever word timestamps and speaker turns the selected STT provider returns are stored. No web search or grounding is used.</p>
                      </div>
                      <div className="flex items-center justify-between"><div className="flex items-center gap-2"><Mail className="w-3.5 h-3.5 text-muted-foreground" /><span className="text-xs font-medium">Send by email</span></div><Switch checked={!!podcastEpisodeRecap.emailEnabled} onCheckedChange={(checked) => setPodcastEpisodeRecap((prev) => ({ ...prev, emailEnabled: checked }))} /></div>
                      <div><label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block mb-1.5">Speaker mapping & recap model</label><ModelSelect value={models.podcast_summary || modelDefaults.podcast_summary || DEFAULT_AI_MODEL} featureId="podcast_summary" defaultModel={modelDefaults.podcast_summary || DEFAULT_AI_MODEL} onChange={(value) => setModels((prev) => ({ ...prev, podcast_summary: value }))} /><p className="text-[10px] text-muted-foreground mt-1">Gemini-native and OpenRouter text models are supported; this path always requires your own matching key.</p></div>
                      <div><div className="flex items-center justify-between mb-1.5"><div className="flex items-center gap-2"><label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Global Episode Brief prompt</label><span className={`text-[10px] px-1.5 py-0.5 rounded-full ${hasCustom ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"}`}>{hasCustom ? "Custom" : "Default"}</span></div>{hasCustom && <button onClick={() => setPodcastEpisodeRecap((prev) => ({ ...prev, customPrompt: "" }))} className="text-xs text-muted-foreground flex items-center gap-1"><RotateCcw className="w-3 h-3" />Reset</button>}</div><textarea value={hasCustom ? podcastEpisodeRecap.customPrompt! : (promptDefaults.podcast_episode || "")} onChange={(e) => { const value = e.target.value; const base = promptDefaults.podcast_episode || ""; setPodcastEpisodeRecap((prev) => ({ ...prev, customPrompt: value === base ? "" : value })); }} rows={12} className="w-full text-xs bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono resize-y leading-relaxed" /><p className="text-[10px] text-muted-foreground mt-1">Used only for the dedicated single-episode brief. Individual podcasts can override it in Manage Podcasts; scheduled news recap focus is configured separately.</p></div>
                    </div>;
                  })()}
                </div>
              </div>

              {/* Custom recaps */}
              {customRecapIds.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Custom Recaps</h3>
                  <p className="text-xs text-muted-foreground -mt-1">{CUSTOM_RECAP_CONTEXT}</p>
                  {customRecapIds.map((id) => {
                    const config = recaps[id];
                    const schedule = config.schedule ?? { hour: 8, days: [] };
                    const isExpanded = expandedRecap === id;
                    const recapDefaultModel = modelDefaults[id] || modelDefaults.digest || DEFAULT_AI_MODEL;
                    const currentModel = models[id] || recapDefaultModel;
                    return (
                      <div key={id} className="border-b border-border overflow-hidden">
                        <div className="flex items-center gap-3 px-4 py-3">
                          <Switch
                            checked={config.enabled}
                            onCheckedChange={(checked) =>
                              setRecaps((prev) => ({ ...prev, [id]: { ...config, enabled: checked } }))
                            }
                          />
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium">{config.label}</p>
                            <p className="text-xs text-muted-foreground flex items-center gap-1">
                              <Clock className="w-3 h-3 inline" />
                              {formatSchedule(schedule, zone)}
                            </p>
                          </div>
                          {config.enabled && (
                            <button
                              onClick={(e) => { e.stopPropagation(); runRecapNow(id, config.label || id); }}
                              disabled={!!runningRecap}
                              title="Generate test · Scheduled recap is unaffected"
                              aria-label={`Generate test for ${config.label || id}`}
                              className="p-1.5 rounded hover:bg-secondary transition-colors flex-shrink-0 text-primary disabled:opacity-50"
                            >
                              {runningRecap === id
                                ? <Loader2 className="w-4 h-4 animate-spin" />
                                : <Play className="w-4 h-4" />}
                            </button>
                          )}
                          <button
                            onClick={() => setExpandedRecap(isExpanded ? null : id)}
                            className="p-1.5 rounded hover:bg-secondary transition-colors flex-shrink-0"
                          >
                            {isExpanded ? <ChevronDown className="w-4 h-4 text-muted-foreground" /> : <ChevronRight className="w-4 h-4 text-muted-foreground" />}
                          </button>
                          <button
                            onClick={() => removeCustomRecap(id)}
                            className="p-1.5 rounded hover:bg-destructive/10 transition-colors flex-shrink-0"
                          >
                            <Trash2 className="w-4 h-4 text-destructive" />
                          </button>
                        </div>
                        {isExpanded && (
                          <div className="px-4 pb-4 space-y-4 border-t border-border pt-3">
                            {/* Email delivery toggle */}
                            <div className="flex items-center justify-between py-1">
                              <div className="flex items-center gap-2">
                                <Mail className="w-3.5 h-3.5 text-muted-foreground" />
                                <span className="text-xs font-medium">Send by email</span>
                              </div>
                              <Switch
                                checked={!!config.emailEnabled}
                                onCheckedChange={(checked) =>
                                  setRecaps((prev) => ({ ...prev, [id]: { ...config, emailEnabled: checked } }))
                                }
                              />
                            </div>
                            {/* Schedule */}
                            <div className="border-t border-border pt-3 space-y-3">
                              <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block">Schedule</label>
                               <RecapSchedulePicker
                                value={schedule}
                                onChange={(s) => setRecaps((prev) => ({ ...prev, [id]: { ...config, schedule: s } }))}
                               />
                            </div>
                            <div>
                              <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block mb-1.5">AI Model</label>
                              <ModelSelect
                                value={currentModel}
                                featureId={id}
                                defaultModel={recapDefaultModel}
                                onChange={(v) => setModels((prev) => ({ ...prev, [id]: v }))}
                              />
                            </div>
                            <div>
                              <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block mb-1.5">Prompt</label>
                              <textarea
                                value={config.customPrompt || ""}
                                onChange={(e) =>
                                  setRecaps((prev) => ({ ...prev, [id]: { ...config, customPrompt: e.target.value } }))
                                }
                                rows={8}
                                className="w-full text-xs bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono resize-y leading-relaxed"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Add custom recap */}
              {showAddRecap ? (
                <div className="border-t border-border py-4 space-y-3">
                  <h3 className="text-sm font-semibold">New Custom Recap</h3>
                  <div>
                    <label className="text-xs font-medium text-muted-foreground block mb-1">Label *</label>
                    <input
                      value={newRecapLabel}
                      onChange={(e) => setNewRecapLabel(e.target.value)}
                      placeholder="e.g. 🧠 AI & Research Weekly"
                      className="w-full text-sm bg-secondary rounded-lg px-3 py-2 outline-none ring-1 ring-transparent focus:ring-primary"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-muted-foreground block mb-1">Description</label>
                    <input
                      value={newRecapDescription}
                      onChange={(e) => setNewRecapDescription(e.target.value)}
                      placeholder="What does this recap cover?"
                      className="w-full text-sm bg-secondary rounded-lg px-3 py-2 outline-none ring-1 ring-transparent focus:ring-primary"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-muted-foreground block mb-1">Schedule</label>
                    <RecapSchedulePicker value={newRecapSchedule} onChange={setNewRecapSchedule} />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-muted-foreground block mb-1">Prompt * <span className="font-normal">(your articles are provided as context)</span></label>
                    <textarea
                      value={newRecapPrompt}
                      onChange={(e) => setNewRecapPrompt(e.target.value)}
                      placeholder="Describe what the AI should produce from your articles…"
                      rows={6}
                      className="w-full text-sm bg-secondary rounded-lg px-3 py-2 outline-none ring-1 ring-transparent focus:ring-primary font-mono resize-y"
                    />
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={addCustomRecap}
                      disabled={!newRecapLabel.trim() || !newRecapPrompt.trim()}
                      className="flex-1 px-3 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
                    >
                      Add Recap
                    </button>
                    <button
                      onClick={() => setShowAddRecap(false)}
                      className="px-3 py-2 rounded-lg bg-secondary text-foreground text-sm hover:bg-secondary/80 transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => setShowAddRecap(true)}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-dashed border-border text-sm text-muted-foreground hover:text-foreground hover:border-border/80 transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  Add Custom Recap
                </button>
              )}

              {/* Source type filters for scheduled news recaps, not Episode Brief generation. */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Scheduled News Recap Sources</h3>
                <p className="text-xs text-muted-foreground">
                  Choose what may contribute to morning, evening, and custom scheduled news recaps. These controls do not turn dedicated YouTube or Podcast Episode Briefs on or off.
                </p>
                <p className="text-[10px] text-muted-foreground/80">
                  {feeds.filter((feed) => feed.includeInRecaps !== false).length} per-feed recap switches on
                  {feeds.some((feed) => feed.recapSignalOnly) && ` · ${feeds.filter((feed) => feed.recapSignalOnly && feed.includeInRecaps !== false).length} high-signal only`}
                  {feeds.some((feed) => feed.recapPrompt?.trim()) && ` · ${feeds.filter((feed) => feed.recapPrompt?.trim()).length} custom focuses`}
                </p>
                <div className="border border-border rounded-lg divide-y divide-border overflow-hidden">
                  {(
                    [
                      { key: "include_rss" as const, label: "RSS Feeds", emoji: "📡", description: "Standard news feeds and websites" },
                      { key: "include_newsletters" as const, label: "Newsletters", emoji: "✉️", description: "Email newsletters" },
                      { key: "include_youtube" as const, label: "YouTube", emoji: "▶️", description: "Completed video summaries in scheduled news recaps", metadataKey: "include_unprocessed_youtube" as const, metadataDescription: "Also allow unsummarized uploads as clearly labelled metadata-only announcements" },
                      { key: "include_podcasts" as const, label: "Podcasts", emoji: "🎙️", description: "Completed transcript-based recaps in scheduled news recaps", metadataKey: "include_unprocessed_podcasts" as const, metadataDescription: "Also allow unsummarized episodes as clearly labelled metadata-only announcements" },
                      { key: "include_agent_news" as const, label: "Agent News", emoji: "🤖", description: "Agent-delivered research reports; per-channel recap rules also apply" },
                      { key: "include_stories" as const, label: "Followed story updates", emoji: "📖", description: "Published reports only; each story must also enable recap inclusion in Monitoring. Quiet checks and full history are excluded." },
                      { key: "include_publications" as const, label: "PDF publications", emoji: "📚", description: "Completed structured issue briefs; raw PDFs are never resent to scheduled recaps" },
                      { key: "include_crawlers" as const, label: "Crawlers", emoji: "🕷️", description: "Web crawler monitoring" },
                      { key: "include_polymarket" as const, label: "Predictions", emoji: "📊", description: "Polymarket prediction tracker check-ins" },
                      { key: "include_bookmarks" as const, label: "Bookmarks", emoji: "🔖", description: "Saved bookmarks (excluded by default)" },
                      { key: "include_notes" as const, label: "Notes", emoji: "📝", description: "Personal notes (excluded by default)" },
                    ] as { key: "include_rss" | "include_newsletters" | "include_youtube" | "include_podcasts" | "include_publications" | "include_agent_news" | "include_stories" | "include_crawlers" | "include_polymarket" | "include_bookmarks" | "include_notes"; label: string; emoji: string; description: string; metadataKey?: "include_unprocessed_youtube" | "include_unprocessed_podcasts"; metadataDescription?: string }[]
                  ).map(({ key, label, emoji, description, metadataKey, metadataDescription }) => (
                    <div key={key}>
                      <div className="flex items-center gap-3 px-4 py-3">
                        <span className="text-base flex-shrink-0">{emoji}</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium">{label}</p>
                          <p className="text-xs text-muted-foreground">{description}</p>
                        </div>
                        <Switch
                          checked={!!(sourceFilters[key] ?? DEFAULT_RECAP_SOURCE_FILTERS[key])}
                          onCheckedChange={(checked) =>
                            setSourceFilters((prev) => ({ ...prev, [key]: checked }))
                          }
                        />
                      </div>
                      {metadataKey && (sourceFilters[key] ?? DEFAULT_RECAP_SOURCE_FILTERS[key]) && (
                        <div className="flex items-center gap-3 border-t border-border/60 bg-secondary/20 px-4 py-2.5 pl-12">
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-medium">Include unprocessed episode announcements</p>
                            <p className="text-[10px] leading-relaxed text-muted-foreground">{metadataDescription}</p>
                          </div>
                          <Switch
                            checked={!!(sourceFilters[metadataKey] ?? DEFAULT_RECAP_SOURCE_FILTERS[metadataKey])}
                            onCheckedChange={(checked) =>
                              setSourceFilters((prev) => ({ ...prev, [metadataKey]: checked }))
                            }
                          />
                        </div>
                      )}
                    </div>
                  ))}

                  {/* X — three-way: all / none / custom */}
                  <div className="flex items-center gap-3 px-4 py-3">
                    <span className="text-base flex-shrink-0 font-bold leading-none" style={{ fontFamily: "serif" }}>𝕏</span>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium">X (Twitter)</p>
                      <p className="text-xs text-muted-foreground">Posts from X accounts</p>
                    </div>
                    <div className="flex items-center gap-1">
                      {(["all", "custom", "none"] as const).map((opt) => (
                        <button
                          key={opt}
                          onClick={() => setSourceFilters((prev) => ({ ...prev, include_x: opt }))}
                          className={`px-2 py-0.5 rounded text-xs font-medium transition-colors ${
                            (sourceFilters.include_x ?? "all") === opt
                              ? "bg-primary text-primary-foreground"
                              : "bg-secondary text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {opt.charAt(0).toUpperCase() + opt.slice(1)}
                        </button>
                      ))}
                      {(sourceFilters.include_x ?? "all") === "custom" && (
                        <button
                          onClick={() => setShowXManager(true)}
                          className="ml-1 text-xs text-primary hover:underline"
                        >
                          Configure
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>


            </div>

          ) : (
          // Prompts tab — non-recap AI features
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                Models and prompts for followed-story research, article analysis, AI chat, and other features. Scheduled news recap and dedicated Episode Brief prompts are managed separately in the <strong>Recaps</strong> tab.
              </p>

              {newsletters.map(({ prompt }) => (
              <div key={prompt.id} className="border-b border-border overflow-hidden">
                <button
                  onClick={() => setExpandedPrompt(expandedPrompt === prompt.id ? null : prompt.id)}
                  className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-secondary/50 transition-colors"
                >
                  {expandedPrompt === prompt.id ? <ChevronDown className="w-4 h-4 text-muted-foreground flex-shrink-0" /> : <ChevronRight className="w-4 h-4 text-muted-foreground flex-shrink-0" />}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{prompt.label}</p>
                    <p className="text-xs text-muted-foreground truncate">{prompt.description}</p>
                  </div>
                  {featureCustomPrompts[prompt.id] && (
                    <span className="text-xs text-primary bg-primary/10 px-2 py-0.5 rounded-full flex-shrink-0">Custom</span>
                  )}
                  <span className="text-xs text-muted-foreground bg-secondary px-2 py-0.5 rounded-full flex-shrink-0 max-w-[120px] truncate">
                    {AVAILABLE_MODELS.find(m => m.value === (models[prompt.id] || modelDefaults[prompt.id] || DEFAULT_AI_MODEL))?.label?.replace(/ ⚠️.*/, "") || (models[prompt.id] || modelDefaults[prompt.id] || DEFAULT_AI_MODEL)}
                  </span>
                </button>
                  {expandedPrompt === prompt.id && (
                   <div className="px-4 pb-4 space-y-3 border-t border-border pt-3">
                     <div>
                       <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block mb-1.5">AI Model</label>
                       <ModelSelect
                         value={models[prompt.id] || modelDefaults[prompt.id] || DEFAULT_AI_MODEL}
                         featureId={prompt.id}
                         defaultModel={modelDefaults[prompt.id] || DEFAULT_AI_MODEL}
                         onChange={(v) => setModels((prev) => ({ ...prev, [prompt.id]: v }))}
                       />
                     </div>
                     <div className="flex items-center justify-between">
                       <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                         {featureCustomPrompts[prompt.id] ? "Custom Prompt (override)" : "Default Prompt"}
                       </label>
                       {featureCustomPrompts[prompt.id] && (
                         <button
                           onClick={() => setFeatureCustomPrompts(prev => ({ ...prev, [prompt.id]: "" }))}
                           className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                         >
                           <RotateCcw className="w-3 h-3" /> Reset to default
                         </button>
                       )}
                     </div>
                     <textarea
                      value={featureCustomPrompts[prompt.id] || promptDefaults[prompt.id] || prompt.fallback}
                      onChange={(e) => {
                        const val = e.target.value;
                        const defaultPrompt = promptDefaults[prompt.id] || prompt.fallback;
                        setFeatureCustomPrompts(prev => ({ ...prev, [prompt.id]: val === defaultPrompt ? "" : val }));
                      }}
                      rows={12}
                      className="w-full text-xs bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono resize-y leading-relaxed"
                    />
                    <p className="text-xs text-muted-foreground">{prompt.help}</p>
                  </div>
                )}
              </div>
              ))}
              {AI_FEATURES.filter(f => !legacyRecapFor(f.id) && !["digest", "youtube_summary", "podcast_summary"].includes(f.id)).map((feature) => {
                const isExpanded = expandedPrompt === feature.id;
                const defaultPrompt = promptDefaults[feature.id] || feature.prompt;
                return (
                  <div key={feature.id} className="border-b border-border overflow-hidden">
                    <button
                      onClick={() => setExpandedPrompt(isExpanded ? null : feature.id)}
                      className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-secondary/50 transition-colors"
                    >
                      {isExpanded ? <ChevronDown className="w-4 h-4 text-muted-foreground flex-shrink-0" /> : <ChevronRight className="w-4 h-4 text-muted-foreground flex-shrink-0" />}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p className="text-sm font-medium truncate">{feature.label}</p>
                          {feature.requiresWebSearch && (
                            <span className="text-[9px] uppercase tracking-wide text-amber-700 dark:text-amber-300 bg-amber-100 dark:bg-amber-950/50 px-1.5 py-0.5 rounded-full flex-shrink-0">{["dataset_enrichment","article_ai_chat"].includes(feature.id)?"Conditional web search":"Grounded search"}</span>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground truncate">{feature.description}</p>
                      </div>
                      <span className="text-xs text-muted-foreground bg-secondary px-2 py-0.5 rounded-full flex-shrink-0 max-w-[120px] truncate">
                        {feature.usesRecapModel
                          ? "Recap model"
                          : AVAILABLE_MODELS.find(m => m.value === (models[feature.id] || modelDefaults[feature.id] || feature.defaultModel))?.label?.replace(/ ⚠️.*/, "") || models[feature.id] || modelDefaults[feature.id] || feature.defaultModel}
                      </span>
                    </button>
                    {isExpanded && (
                      <div className="px-4 pb-4 space-y-3 border-t border-border pt-3">
                        {feature.id === "story_clusters" && (
                          <div className="flex items-center justify-between gap-3 rounded-lg bg-secondary px-3 py-2.5">
                            <div>
                              <p className="text-xs font-semibold">Enable Top Stories</p>
                              <p className="text-xs text-muted-foreground">Runs after feed syncs and shows the Trending icon in All Articles.</p>
                            </div>
                            <Switch checked={topStoriesEnabled} onCheckedChange={setTopStoriesEnabled} />
                          </div>
                        )}
                        {feature.requiresWebSearch && (
                          <div className="rounded-lg border border-amber-300/60 bg-amber-50/60 dark:bg-amber-950/20 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                            {feature.id === "dataset_enrichment" ? "Used only when a story permits external research. GoodBrief-only stories do not search the web." : feature.id === "article_ai_chat" ? "Article chat uses web search. Story Discuss follows its source policy; Story Edit proposes configuration changes without web search." : "This feature uses grounded web search."} Grounded calls through native Gemini require a billing-enabled key; an ordinary free-tier key is never used for search. OpenRouter uses the paid web-search plugin.
                          </div>
                        )}
                        {/* Model selector, unless runtime intentionally inherits each recap's model. */}
                        {feature.usesRecapModel ? (
                          <div className="rounded-lg bg-secondary px-3 py-2.5 text-xs text-muted-foreground">
                            Uses the model selected for the recap being generated, including that model's user-key and automatic fallback policy.
                          </div>
                        ) : (
                          <div>
                            <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block mb-1.5">AI Model</label>
                            <ModelSelect
                              value={models[feature.id] || modelDefaults[feature.id] || feature.defaultModel}
                              featureId={feature.id}
                              defaultModel={modelDefaults[feature.id] || feature.defaultModel}
                              onChange={(v) => setModels((prev) => ({ ...prev, [feature.id]: v }))}
                            />
                            {["story_summary", "dataset_enrichment"].includes(feature.id) && (
                              <p className="mt-1.5 text-xs text-muted-foreground">
                                Default for all stories. Override for one story in its Monitoring settings.
                              </p>
                            )}
                            {["story_summary", "dataset_enrichment"].includes(feature.id) && (
                              <p className="mt-1.5 text-xs text-muted-foreground">
                                {String(models[feature.id] || modelDefaults[feature.id] || feature.defaultModel).startsWith('gemini')
                                  ? <>Gemini story research always starts on a paid-capable key, including planning and report writing.
                                    {' '}Key route{geminiGroundingKey.trim() || (geminiKey.trim() && !geminiFreeTier) ? '' : ' required'}:
                                    {' '}{geminiGroundingKey.trim() ? 'Paid Gemini key' : geminiKey.trim() && !geminiFreeTier ? 'Main Gemini key (marked non-free-tier)' : 'No paid-capable Gemini key configured'}.
                                    {' '}Never falls back to the free main key. Configured OpenRouter quota fallback still applies.</>
                                  : <>Uses your OpenRouter key. Native Gemini’s paid-key requirement does not apply to this selected model.</>}
                                {' '}<button type="button" onClick={() => setActiveTab('keys')} className="text-primary hover:underline">Manage API keys</button>
                                {' '}Routing reflects these Settings values; save any changes to apply them.
                              </p>
                            )}
                            {feature.id === "article_ai_chat" && (
                              <p className="mt-1.5 text-xs text-muted-foreground">
                                Used for article conversations, story Discuss, and Edit proposals. Story edits always require your confirmation.
                              </p>
                            )}
                          </div>
                        )}
                        {feature.customizable ? (
                          <>
                            <div>
                              <div className="flex items-center justify-between mb-1.5">
                                <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                  {featureCustomPrompts[feature.id] ? "Custom Prompt (override)" : "System Prompt (default)"}
                                </label>
                                {featureCustomPrompts[feature.id] && (
                                  <button
                                    onClick={() => setFeatureCustomPrompts((prev) => ({ ...prev, [feature.id]: "" }))}
                                    className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                                  >
                                    <RotateCcw className="w-3 h-3" /> Reset to default
                                  </button>
                                )}
                              </div>
                              <textarea
                                value={featureCustomPrompts[feature.id] || defaultPrompt}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setFeatureCustomPrompts((prev) => ({
                                    ...prev,
                                    [feature.id]: val === defaultPrompt ? "" : val,
                                  }));
                                }}
                                rows={10}
                                className="w-full text-xs bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono resize-y leading-relaxed"
                              />
                              {!featureCustomPrompts[feature.id] && (
                                <p className="text-xs text-muted-foreground mt-1">Edit to override the default prompt.</p>
                              )}
                              {feature.id === "story_summary" && (
                                <p className="mt-1.5 text-xs text-muted-foreground">
                                  Sets report style and depth. Sources, schedule, notification criteria and recap inclusion belong in each story’s Monitoring settings.
                                </p>
                              )}
                              {feature.id === "dataset_enrichment" && (
                                <p className="mt-1.5 text-xs text-muted-foreground">
                                  Guides report research. Chart lookups follow each chart’s definition; web access is controlled in Monitoring, not by this prompt.
                                </p>
                              )}
                            </div>
                            <div>
                              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">Context Provided</h4>
                              <p className="text-xs text-foreground/80 bg-secondary rounded-lg p-3 leading-relaxed">
                                {feature.contextDescription}
                              </p>
                            </div>
                          </>
                        ) : (
                          <>
                            <div>
                              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">System Prompt</h4>
                              <pre className="text-xs text-foreground/80 bg-secondary rounded-lg p-3 whitespace-pre-wrap font-mono leading-relaxed max-h-48 overflow-y-auto">
                                {defaultPrompt}
                              </pre>
                            </div>
                            <div>
                              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">Context Provided</h4>
                              <p className="text-xs text-foreground/80 bg-secondary rounded-lg p-3 leading-relaxed">
                                {feature.contextDescription}
                              </p>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </SettingsSectionBody>

        {/* Footer */}
        <div className="px-4 py-3 sm:px-6 border-t border-border flex-shrink-0 flex justify-end">
          <button
            onClick={handleSave}
            disabled={saving || loading || !preferencesReady}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
          >
            {saved ? <Check className="w-4 h-4" /> : <Save className="w-4 h-4" />}
            {saved ? "Saved!" : saving ? "Saving..." : "Save Changes"}
          </button>
        </div>
      </div>
    </div></Modal>
    {showXManager && (
      <XManager
        open={showXManager}
        onOpenChange={setShowXManager}
        feeds={feeds.filter(f => f.feedType === "x")}
        onFeedsChanged={() => {}}
        showCustomRecapColumn={(sourceFilters.include_x ?? "all") === "custom"}
        customRecapFeedIds={sourceFilters.x_recap_feed_ids ?? []}
        onCustomRecapFeedIdsChange={(ids) => setSourceFilters((prev) => ({ ...prev, x_recap_feed_ids: ids }))}
      />
    )}
    </>
  );
}
