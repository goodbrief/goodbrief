import { useState } from "react";
import { ChevronDown, ChevronRight, RotateCcw, Youtube, Podcast, Languages } from "lucide-react";
import { DEFAULT_RECAP_SOURCE_FILTERS, type RecapSourceFilters } from "@/lib/preferencesApi";
import { Switch } from "@/components/ui/switch";
import type { Feed } from "@/types/rss";
import PreferenceForm, { type EditorData } from "./PreferenceForm";
import SettingsLink from "../SettingsLink";

export default function RecapPreferences({ prefs, defaults, feeds }: EditorData & {feeds: Feed[]}) {
  const [youtubeEpisodeRecap, setYoutubeEpisodeRecap] = useState({ enabled: true, ...prefs.youtube_episode_recap });
  const [podcastEpisodeRecap, setPodcastEpisodeRecap] = useState({ enabled: true, ...prefs.podcast_episode_recap });
  const [youtubeEpisodeExpanded, setYoutubeEpisodeExpanded] = useState(false);
  const [podcastEpisodeExpanded, setPodcastEpisodeExpanded] = useState(false);

  const recapOutputLanguages = defaults.recapOutputLanguages?.length ? defaults.recapOutputLanguages : [{ code: "en", label: "English" }];
  const [recapOutputLanguage, setRecapOutputLanguage] = useState(recapOutputLanguages.some(l => l.code === prefs.recap_output_language) ? prefs.recap_output_language : defaults.recapOutputLanguageDefault || "en");
  const promptDefaults = defaults.prompts;
  const [sourceFilters, setSourceFilters] = useState<RecapSourceFilters>({ ...DEFAULT_RECAP_SOURCE_FILTERS, ...prefs.recap_source_filters });

  return <PreferenceForm draft={{ recap_output_language: recapOutputLanguage, recap_source_filters: sourceFilters, youtube_episode_recap: youtubeEpisodeRecap, podcast_episode_recap: podcastEpisodeRecap }}>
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
