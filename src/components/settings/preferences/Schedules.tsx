import type { Feed } from "@/types/rss";
import { DEFAULT_SCHEDULE, formatScheduleConfig, type ScheduleConfig } from "../../SchedulePicker";
import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { legacyRecapFor } from "@/adapters/registry";
import SettingsSectionBody from "../../settings/SettingsSectionBody";
import { Newspaper, Info, Clock, Sparkles, Globe } from "lucide-react";
import { builtInRecaps } from "@/lib/preferencesApi";
import { formatStorySchedule } from "@/lib/storySchedule";
import type { EditorData } from "./PreferenceForm";
import SettingsLink from "../SettingsLink";
import type { Story } from "@/types/stories";
import type { Edition } from "@/lib/recapModulesApi";
import { legacyEditions, formatSchedule } from "./legacyEditions";
export default function Schedules({ prefs, feeds, stories, editions }: EditorData & { feeds: Feed[]; stories: Story[]; editions: Edition[] }) {
  const { zone, displayZone: timeZone } = useReaderTimeZone();
  const recaps = legacyEditions(prefs);
  const podcastEpisodeRecap = prefs.podcast_episode_recap ?? { enabled: true };
  return <SettingsSectionBody>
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


      <p><SettingsLink panel="sources" sub="schedules">Source schedules</SettingsLink> · <SettingsLink panel="sources" sub="monitoring">Story monitoring</SettingsLink></p>
      {editions.length ? <section><h3>Edition schedules</h3>{editions.map(e => <p key={e.id}>{e.label} · {e.enabled && e.schedule ? formatSchedule(e.schedule, zone) : "Disabled"}</p>)}</section> : <>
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
                <SettingsLink panel="recaps" sub="editions">Edit</SettingsLink>
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-3 py-3 border-b border-border">
          <div className={`w-2 h-2 rounded-full ${podcastEpisodeRecap.enabled ? "bg-primary" : "bg-muted-foreground/30"}`} />
          <div className="flex-1"><p className="text-sm font-medium">🎙️ Podcast Episode Briefs</p><p className="text-xs text-muted-foreground">Event-driven after transcription · {podcastEpisodeRecap.enabled ? "Enabled" : "Disabled"}</p></div>
          <SettingsLink panel="recaps" sub="editions">Edit</SettingsLink>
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
                  <SettingsLink panel="recaps" sub="editions">Edit</SettingsLink>
                </div>
              );
            })}
          </div>
        )}

      </>}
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
                <a className="text-primary underline" href={"?" + new URLSearchParams({ panel: "sources", sub: "manage", kind: "crawlers", feed: f.id })}>Edit</a>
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
        <SettingsLink panel="sources" sub="monitoring">Manage followed stories</SettingsLink>
      </div>
    </div>
  </SettingsSectionBody>;
}
