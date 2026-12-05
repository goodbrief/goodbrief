import { useState } from "react";
import { Switch } from "@/components/ui/switch";
import { recapApi, type Edition } from "@/lib/recapModulesApi";
import { legacyEditions } from "./legacyEditions";
import PreferenceForm, { type EditorData } from "./PreferenceForm";

function EditionEmail({ initial }: { initial: Edition }) {
  const [edition, setEdition] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function toggle(email_enabled: boolean) {
    setBusy(true); setError("");
    try {
      await recapApi.updateEdition(edition, { email_enabled });
      const updated = (await recapApi.editions()).find(row => row.id === edition.id);
      if (!updated) throw new Error("Edition unavailable");
      setEdition(updated);
    }
    catch { setError("Could not save delivery. Reopen this page to reload the edition."); }
    finally { setBusy(false); }
  }
  return <div><label className="flex items-center justify-between gap-3">{edition.label}
    <Switch checked={edition.email_enabled} disabled={busy} onCheckedChange={toggle} /></label>
    {error && <p role="alert">{error}</p>}</div>;
}

export default function EmailDelivery({ prefs, editions }: EditorData & { editions: Edition[] }) {
  const [recaps, setRecaps] = useState(() => legacyEditions(prefs));
  const [youtube, setYoutube] = useState({ enabled: true, ...prefs.youtube_episode_recap });
  const [podcast, setPodcast] = useState({ enabled: true, ...prefs.podcast_episode_recap });
  return <PreferenceForm draft={{ recaps, youtube_episode_recap: youtube, podcast_episode_recap: podcast }}>
    <h3 className="font-semibold">Edition emails</h3>
    {editions.length ? editions.map(e => <EditionEmail key={e.id} initial={e} />) : Object.entries(recaps).map(([key, r]) =>
      <label key={key} className="flex items-center justify-between gap-3">{r.label || key}
        <Switch checked={!!r.emailEnabled} onCheckedChange={emailEnabled => setRecaps({ ...recaps, [key]: { ...r, emailEnabled } })} /></label>)}
    <h3 className="font-semibold">Episode emails</h3>
    <label className="flex items-center justify-between">YouTube Episode Briefs<Switch checked={!!youtube.emailEnabled} onCheckedChange={emailEnabled => setYoutube({ ...youtube, emailEnabled })} /></label>
    <label className="flex items-center justify-between">Podcast Episode Briefs<Switch checked={!!podcast.emailEnabled} onCheckedChange={emailEnabled => setPodcast({ ...podcast, emailEnabled })} /></label>
  </PreferenceForm>;
}
