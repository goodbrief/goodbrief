import { zoneLabel } from "@/lib/scheduleTimeZone";
import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import type { DigestRunResponse } from "@/lib/api";
import { errorMessage } from "@/lib/errorMessage";
import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Plus, Trash2, RotateCcw, Clock, Play, Loader2, Youtube, Podcast, Languages } from "lucide-react";
import { http } from "@/lib/http";
import { assertDigestRunSucceeded, digestRunIsPending } from "@/lib/api";
import { builtInRecaps, DEFAULT_RECAP_SOURCE_FILTERS, type RecapSchedule, type RecapSourceFilters } from "@/lib/preferencesApi";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import type { Feed } from "@/types/rss";
import PreferenceForm, { type EditorData } from "./PreferenceForm";
import SettingsLink from "../SettingsLink";
import { DEFAULT_SCHEDULES, DAYS_SHORT, formatSchedule, legacyEditions } from "./legacyEditions";
import { useLocation } from "react-router-dom";

const CUSTOM_RECAP_CONTEXT = "Lookback window matches the recap's schedule interval — weekly schedule = 7 days, bi-weekly ≈ 3–4 days, daily = 24h. Adjusts automatically when you change the schedule. Windows count when an article arrived in GoodBrief (not its publication date), so slow-syncing sources are never skipped for arriving late.";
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
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${active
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

export default function RecapPreferences({ prefs, defaults, feeds, hasEditions }: EditorData & { feeds: Feed[]; hasEditions: boolean }) {
  const { zone } = useReaderTimeZone();
  const { toast } = useToast();
  const { hash } = useLocation();
  const [recaps, setRecaps] = useState(() => legacyEditions(prefs));
  const [expandedRecap, setExpandedRecap] = useState<string | null>(hash.startsWith("#recap-deduplicate-") ? hash.slice("#recap-deduplicate-".length) : null);
  useEffect(() => {
    if (hash.startsWith("#recap-deduplicate-")) setExpandedRecap(hash.slice("#recap-deduplicate-".length));
  }, [hash]);
  const [newRecapLabel, setNewRecapLabel] = useState("");
  const [newRecapDescription, setNewRecapDescription] = useState("");
  const [newRecapPrompt, setNewRecapPrompt] = useState("");
  const [newRecapSchedule, setNewRecapSchedule] = useState<RecapSchedule>({ hour: 8, days: [] });
  const [showAddRecap, setShowAddRecap] = useState(false);
  const [runningRecap, setRunningRecap] = useState<string | null>(null);

  const [youtubeEpisodeRecap, setYoutubeEpisodeRecap] = useState({ enabled: true, ...prefs.youtube_episode_recap });
  const [podcastEpisodeRecap, setPodcastEpisodeRecap] = useState({ enabled: true, ...prefs.podcast_episode_recap });
  const [youtubeEpisodeExpanded, setYoutubeEpisodeExpanded] = useState(false);
  const [podcastEpisodeExpanded, setPodcastEpisodeExpanded] = useState(false);

  const recapOutputLanguages = defaults.recapOutputLanguages?.length ? defaults.recapOutputLanguages : [{ code: "en", label: "English" }];
  const [recapOutputLanguage, setRecapOutputLanguage] = useState(recapOutputLanguages.some(l => l.code === prefs.recap_output_language) ? prefs.recap_output_language : defaults.recapOutputLanguageDefault || "en");
  const promptDefaults = defaults.prompts;
  const [sourceFilters, setSourceFilters] = useState<RecapSourceFilters>({ ...DEFAULT_RECAP_SOURCE_FILTERS, ...prefs.recap_source_filters });

  const runRecapNow = async (digestType: string, label: string) => {
    setRunningRecap(digestType);
    try {
      const data = await http.post<DigestRunResponse>("/api/digests/generate", { digestType, force: true });
      if (digestRunIsPending(data)) {
        toast({ title: `${label} test is running`, description: "Running in the background. Return to What's New when it finishes; your scheduled recap is unaffected." });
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

  const customRecapIds = Object.entries(recaps)
    .filter(([, v]) => v.isCustom)
    .map(([k]) => k);

  return <PreferenceForm draft={{ recaps, recap_output_language: recapOutputLanguage, recap_source_filters: sourceFilters, youtube_episode_recap: youtubeEpisodeRecap, podcast_episode_recap: podcastEpisodeRecap }}>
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

    {!hasEditions && <>
      {/* Built-in recaps */}
      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Scheduled Recaps</h3>
        {builtInRecaps(zone).map((recap) => {
          const config = recaps[recap.id] || { enabled: recap.defaultEnabled, customPrompt: "", schedule: DEFAULT_SCHEDULES[recap.id] };
          const schedule = config.schedule ?? DEFAULT_SCHEDULES[recap.id];
          const isExpanded = expandedRecap === recap.id;
          const hasCustomPrompt = config.customPrompt && config.customPrompt.trim().length > 0;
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

                  <SettingsLink panel="delivery" sub="recap-email">Email delivery settings</SettingsLink>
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
                  <SettingsLink panel="recaps" sub="sections">Configure recap sections</SettingsLink>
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
                  <SettingsLink panel="models" sub="features">Choose feature model</SettingsLink>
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
                Windows count when an article <span className="font-medium text-foreground/80">arrived in GoodBrief</span>, not when the source published it. Slow-syncing sources land in the recap after their sync — nothing is skipped for arriving late. Articles published more than 7 days ago are never included.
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
    </>}
    {/* Dedicated Episode Briefs — event-driven, not scheduled news recaps. */}
    <div className="space-y-2">
      <h3 id="episode-briefs" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Dedicated Episode Briefs · Event-Driven</h3>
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
              <SettingsLink panel="delivery" sub="recap-email">Email delivery settings</SettingsLink> · <SettingsLink panel="models" sub="features">Choose feature model</SettingsLink>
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
              <SettingsLink panel="sources" sub="processing" hash="#podcast-stt">Change STT provider/model</SettingsLink>
              <p>The complete transcript, processing metadata, and whatever word timestamps and speaker turns the selected STT provider returns are stored. No web search or grounding is used.</p>
            </div>
            <SettingsLink panel="delivery" sub="recap-email">Email delivery settings</SettingsLink> · <SettingsLink panel="models" sub="features">Choose feature model</SettingsLink>
            <div><div className="flex items-center justify-between mb-1.5"><div className="flex items-center gap-2"><label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Global Episode Brief prompt</label><span className={`text-[10px] px-1.5 py-0.5 rounded-full ${hasCustom ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"}`}>{hasCustom ? "Custom" : "Default"}</span></div>{hasCustom && <button onClick={() => setPodcastEpisodeRecap((prev) => ({ ...prev, customPrompt: "" }))} className="text-xs text-muted-foreground flex items-center gap-1"><RotateCcw className="w-3 h-3" />Reset</button>}</div><textarea value={hasCustom ? podcastEpisodeRecap.customPrompt! : (promptDefaults.podcast_episode || "")} onChange={(e) => { const value = e.target.value; const base = promptDefaults.podcast_episode || ""; setPodcastEpisodeRecap((prev) => ({ ...prev, customPrompt: value === base ? "" : value })); }} rows={12} className="w-full text-xs bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono resize-y leading-relaxed" /><p className="text-[10px] text-muted-foreground mt-1">Used only for the dedicated single-episode brief. Individual podcasts can override it in Manage Podcasts; scheduled news recap focus is configured separately.</p></div>
          </div>;
        })()}
      </div>
    </div>
    {!hasEditions && <>
      {/* Custom recaps */}
      {customRecapIds.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Custom Recaps</h3>
          <p className="text-xs text-muted-foreground -mt-1">{CUSTOM_RECAP_CONTEXT}</p>
          {customRecapIds.map((id) => {
            const config = recaps[id];
            const schedule = config.schedule ?? { hour: 8, days: [] };
            const isExpanded = expandedRecap === id;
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
                    <SettingsLink panel="delivery" sub="recap-email">Email delivery settings</SettingsLink>
                    {/* Schedule */}
                    <div className="border-t border-border pt-3 space-y-3">
                      <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block">Schedule</label>
                      <RecapSchedulePicker
                        value={schedule}
                        onChange={(s) => setRecaps((prev) => ({ ...prev, [id]: { ...config, schedule: s } }))}
                      />
                    </div>
                    <SettingsLink panel="models" sub="features">Choose feature model</SettingsLink>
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

    </>}
    {/* Source type filters for scheduled news recaps, not Episode Brief generation. */}
    <div className="space-y-2">
      <h3 id="source-filters" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Scheduled News Recap Sources</h3>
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
                className={`px-2 py-0.5 rounded text-xs font-medium transition-colors ${(sourceFilters.include_x ?? "all") === opt
                    ? "bg-primary text-primary-foreground"
                    : "bg-secondary text-muted-foreground hover:text-foreground"
                  }`}
              >
                {opt.charAt(0).toUpperCase() + opt.slice(1)}
              </button>
            ))}

          </div>
          {sourceFilters.include_x === "custom" && <fieldset className="mt-2 space-y-2">
            <legend className="text-sm font-medium">X sources to include</legend>
            {feeds.filter(feed => feed.feedType === "x").map(feed => <label key={feed.id} className="flex items-center gap-2 text-sm">
              <Switch checked={!!sourceFilters.x_recap_feed_ids?.includes(feed.id)} onCheckedChange={checked =>
                setSourceFilters(previous => {
                  const ids = previous.x_recap_feed_ids ?? [];
                  return { ...previous, x_recap_feed_ids: checked ? [...ids, feed.id] : ids.filter(id => id !== feed.id) };
                })} />{feed.title}
            </label>)}
            <SettingsLink panel="sources" sub="manage" kind="x">Manage X sources</SettingsLink>
          </fieldset>}
        </div>
      </div>
    </div>
  </PreferenceForm>;
}
