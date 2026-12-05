import { errorMessage } from "@/lib/errorMessage";
import { newsletters } from "@/adapters/registry";
import { Modal } from "@/components/ui/modal";
import { useState } from "react";
import { ExternalLink, KeyRound } from "lucide-react";
import { AI_FEATURES, saveUserPreferences } from "@/lib/preferencesApi";

// Tested with every GoodBrief call type (plain/json/stream/web); the fully
// free GPT-OSS :free variant needs an OpenRouter privacy opt-in, so the
// low-cost-but-frictionless Flash Lite is the onboarding default.
const DEFAULT_OR_MODEL = "google/gemini-3.1-flash-lite";

/** First-sign-in onboarding for approved accounts:
 *  GoodBrief never uses shared AI keys, so AI features stay off until
 *  the user saves their own key(s). Two paths:
 *   A) one Gemini key — covers text, files, and YouTube; web search needs billing
 *   B) OpenRouter key with a low-cost model as default for all text
 *      features + an optional Gemini key ONLY for YouTube summaries (the
 *      only feature that requires the native Gemini API).
 *  Shown persistently (every session) until completed; "Later" silences it
 *  for the current session only. */
export default function ByokOnboarding({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<"gemini" | "openrouter">("gemini");
  const [geminiKey, setGeminiKey] = useState("");
  const [orKey, setOrKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const save = async () => {
    setError("");
    if (mode === "gemini") {
      const v = geminiKey.trim();
      if (!v.startsWith("AIza") || v.length < 30) {
        setError("That doesn't look like a Gemini API key (starts with AIza…).");
        return;
      }
      setSaving(true);
      try {
        await saveUserPreferences({ api_keys: { gemini: v } });
        onDone();
      } catch (e: unknown) {
        setError(errorMessage(e) || "Saving failed — please try again.");
      } finally {
        setSaving(false);
      }
    } else {
      const or = orKey.trim();
      if (!or.startsWith("sk-or-")) {
        setError("That doesn't look like an OpenRouter key (starts with sk-or-…).");
        return;
      }
      const gm = geminiKey.trim();
      if (gm && (!gm.startsWith("AIza") || gm.length < 30)) {
        setError("The Gemini key doesn't look right (starts with AIza…) — leave it empty to skip.");
        return;
      }
      setSaving(true);
      try {
        // Free OR model becomes the default for every feature that supports
        // it; YouTube summaries stay on Gemini (native-only) and need the extra key.
        const model_preferences = Object.fromEntries(
          AI_FEATURES.filter((f) => !f.nativeOnly).map((f) => [f.id, DEFAULT_OR_MODEL]),
        );
        for (const { prompt } of newsletters) model_preferences[prompt.id] = DEFAULT_OR_MODEL;
        await saveUserPreferences({
          api_keys: { openrouter: or, ...(gm ? { gemini: gm } : {}) },
          model_preferences,
        });
        onDone();
      } catch (e: unknown) {
        setError(errorMessage(e) || "Saving failed — please try again.");
      } finally {
        setSaving(false);
      }
    }
  };

  const aiStudioLink = (
    <a
      href="https://aistudio.google.com/apikey"
      target="_blank"
      rel="noopener noreferrer"
      className="text-primary hover:underline inline-flex items-center gap-0.5"
    >
      Google AI Studio <ExternalLink className="w-3 h-3" />
    </a>
  );

  return (
    <Modal label="AI setup" onClose={onDone} closeDisabled={saving}><div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
      <div className="bg-card border border-border rounded-2xl max-w-md w-full p-6 space-y-4 my-8">
        <div className="flex items-center gap-2.5">
          <KeyRound className="w-5 h-5 text-primary" />
          <h2 className="font-serif text-lg font-semibold">One step to unlock AI features</h2>
        </div>
        <p className="text-sm text-muted-foreground leading-relaxed">
          GoodBrief runs its AI features on <b>your own API key</b>, so usage stays under your
          control. Reading remains available without a key; AI usage and provider charges depend
          on the setup you choose below.
        </p>
        <div className="flex gap-2">
          <button
            onClick={() => setMode("gemini")}
            className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${mode === "gemini" ? "bg-primary text-primary-foreground" : "bg-secondary text-muted-foreground"}`}
          >
            Google Gemini
          </button>
          <button
            onClick={() => setMode("openrouter")}
            className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${mode === "openrouter" ? "bg-primary text-primary-foreground" : "bg-secondary text-muted-foreground"}`}
          >
            OpenRouter
          </button>
        </div>

        {mode === "gemini" ? (
          <>
            <p className="text-sm text-muted-foreground">
              <b>Simplest option.</b> One key covers text features, YouTube summaries, and PDF import.
              Create a free key in {aiStudioLink}. Search-grounded features (article chat,
              including its fact-check action, article-content fallback, and story auto-enrichment) require billing and the
              Search Grounding checkbox in Connections → Provider keys; otherwise add OpenRouter there later.
            </p>
            <input
              type="password"
              value={geminiKey}
              onChange={(e) => setGeminiKey(e.target.value)}
              placeholder="AIza…"
              className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
              autoComplete="one-time-code" data-1p-ignore data-lpignore="true"
            />
          </>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              Get a key at{" "}
              <a href="https://openrouter.ai/keys" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-0.5">
                openrouter.ai <ExternalLink className="w-3 h-3" />
              </a>
              . We'll set <b>Gemini Flash Lite via OpenRouter</b> as your default for all AI
              provider-agnostic features. Usage is billed by OpenRouter; web-search calls add a
              small per-search charge. (A fully free model is selectable later in Settings and
              may require a privacy opt-in at OpenRouter.)
            </p>
            <input
              type="password"
              value={orKey}
              onChange={(e) => setOrKey(e.target.value)}
              placeholder="sk-or-…"
              className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
              autoComplete="one-time-code" data-1p-ignore data-lpignore="true"
            />
            <p className="text-sm text-muted-foreground">
              <b>Optional:</b> YouTube summaries are the only feature that requires the
              Gemini API directly. Add a free Gemini key from {aiStudioLink} to enable them:
            </p>
            <input
              type="password"
              value={geminiKey}
              onChange={(e) => setGeminiKey(e.target.value)}
              placeholder="AIza… (optional — for YouTube summaries)"
              className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
              autoComplete="one-time-code" data-1p-ignore data-lpignore="true"
            />
          </>
        )}

        {error && <p className="text-xs text-red-500">{error}</p>}
        <div className="flex gap-2">
          <button
            onClick={save}
            disabled={saving || (mode === "gemini" ? !geminiKey.trim() : !orKey.trim())}
            className="flex-1 px-4 py-2.5 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save"}
          </button>
          <button
            onClick={() => { sessionStorage.setItem("gb-byok-later", "1"); onDone(); }}
            className="px-4 py-2.5 rounded-lg bg-secondary text-sm text-muted-foreground hover:bg-surface-hover transition-colors"
          >
            Later
          </button>
        </div>
        <p className="text-xs text-muted-foreground">
          Changeable anytime in Settings → Connections → Provider keys. Reading feeds works without any key —
          only AI features need one.
        </p>
      </div>
    </div></Modal>
  );
}
