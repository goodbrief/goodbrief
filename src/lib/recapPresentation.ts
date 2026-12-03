import { legacyRecapFor } from "@/adapters/registry";
type Summary = { digestType: string; isTest?: boolean; customPrompt?: string | null; data: { title?: string; text: string; refs: { title?: string; source?: string }[] } };
export function isEpisodeBrief(d: Summary) { return d.digestType === "youtube_episode" || d.digestType === "podcast_episode"; }
export function recapTitle(d: Summary) {
  if (isEpisodeBrief(d)) return d.data.refs[0]?.title || "Episode brief";
  if (d.data.title?.trim()) return d.data.title;
  if (d.digestType === "custom" || d.customPrompt) return "Custom recap";
  const legacy = legacyRecapFor(d.digestType);
  if (legacy) return legacy.fallbackTitle;
  return d.digestType === "morning" ? "Morning briefing" : d.digestType === "evening" ? "Evening recap" : "Custom recap";
}
export function recapLabel(d: Summary) {
  if (d.isTest) return "Test recap · Does not affect scheduled briefings";
  if (isEpisodeBrief(d)) return `${d.data.refs[0]?.source || (d.digestType === "youtube_episode" ? "YouTube" : "Podcast")} · Episode brief`;
  const legacy = legacyRecapFor(d.digestType);
  if (legacy) return legacy.label;
  return d.digestType === "morning" || d.digestType === "evening" ? "Daily briefing" : "Custom briefing";
}
export function recapPreview(text: string) {
  return text.split("\n").map(s => s.trim()).filter(s => s && !/^#{1,4}\s|^\*\*[^*]+\*\*$|^[-*]{3,}$/.test(s)).slice(0,3).join(" ");
}
