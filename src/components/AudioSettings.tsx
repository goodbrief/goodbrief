import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { http } from "@/lib/http";
import { TtsSettings } from "./TtsSettings";
import type { TtsSettings as TtsConfig } from "@/lib/ttsApi";

const button = "rounded-lg px-3 py-2 text-sm bg-secondary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50";

/** Outbound recap audio, distinct from subscribed podcasts and their transcription. */
export function AudioSettings({ value, onChange, onOpenKeys }: {
  value: TtsConfig; onChange: (value: TtsConfig) => void; onOpenKeys: () => void;
}) {
  return <div className="space-y-6">
    <div className="space-y-2">
      <h3 className="text-base font-semibold">Audio recaps</h3>
      <p className="text-xs text-muted-foreground">Create spoken episodes from a recap, then listen here or in your podcast app.</p>
      <button type="button" className="text-sm text-primary underline focus-visible:ring-2 focus-visible:ring-primary rounded" onClick={onOpenKeys}>Manage API keys</button>
    </div>
    <TtsSettings value={value} onChange={onChange} />
    <PersonalAudioFeed />
  </div>;
}

function PersonalAudioFeed() {
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true); setError("");
    http.get<{ token: string | null }>("/api/podcast/token")
      .then(data => { if (active) setToken(data.token); })
      .catch(() => { if (active) setError("Could not load your audio feed. Try again."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [attempt]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const feedUrl = token ? `${import.meta.env.VITE_API_URL || window.location.origin}/api/podcast/${token}` : "";
  async function generate() {
    if (token && !window.confirm("Regenerate your private feed URL? The old URL will stop working. You will need to subscribe again in your podcast app.")) return;
    setBusy(true); setError(""); setCopied(false);
    try {
      const data = await http.post<{ token: string }>("/api/podcast/generate-token");
      if (!data.token) throw new Error("Missing feed token");
      setToken(data.token);
    } catch { setError("Could not create your feed URL. Try again."); }
    finally { setBusy(false); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(feedUrl); setCopied(true); setError(""); }
    catch { setError("Could not copy the URL. Select it and copy it manually."); }
  }
  return <section className="space-y-3 border-t border-border pt-5" aria-labelledby="personal-audio-feed-title">
    <h3 id="personal-audio-feed-title" className="text-sm font-semibold">Personal Audio Recap Feed</h3>
    <p className="text-xs text-muted-foreground">Add this private RSS URL to your podcast app. Episodes appear after you generate audio on a recap. This is separate from podcasts you follow in GoodBrief.</p>
    <p className="text-xs text-muted-foreground">Keep this URL private: anyone with the link can listen to your generated recaps.</p>
    {loading ? <p role="status" className="text-sm text-muted-foreground">Loading your feed…</p> : token ? <>
      <label htmlFor="personal-audio-feed-url" className="block text-xs font-medium">Private podcast subscription URL</label>
      <div className="flex items-center gap-2">
        <input id="personal-audio-feed-url" readOnly value={feedUrl} onClick={e => e.currentTarget.select()}
          className="min-w-0 flex-1 text-xs bg-secondary rounded-lg px-3 py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary" />
        <button type="button" className={button} disabled={busy} aria-label={copied ? "Feed URL copied" : "Copy feed URL"} onClick={copy}>
          {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
        </button>
      </div>
      <button type="button" className={button} disabled={busy} onClick={generate}>{busy ? "Regenerating…" : "Regenerate feed URL"}</button>
      <p className="text-xs text-muted-foreground">Regeneration takes effect immediately and invalidates the old URL. It does not delete your recordings.</p>
    </> : !error && <button type="button" className={button} disabled={busy} onClick={generate}>{busy ? "Creating…" : "Create private feed URL"}</button>}
    {error && <div className="space-y-2"><p role="alert" className="text-sm text-destructive">{error}</p>
      {!token && <button type="button" className={button} disabled={busy} onClick={() => setAttempt(a => a + 1)}>Try again</button>}
    </div>}
  </section>;
}
