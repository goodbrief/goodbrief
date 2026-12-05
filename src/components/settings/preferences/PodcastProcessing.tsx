import { useState } from "react";
import { PODCAST_STT_MODELS, podcastSttModelHelp } from "@/lib/podcastSttModels";
import { DEFAULT_AI_MODEL } from "@/lib/preferencesApi";
import PreferenceForm, { type EditorData } from "./PreferenceForm";
import SettingsLink from "../SettingsLink";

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

export default function PodcastProcessing({ prefs }: EditorData) {
  const keys = prefs.api_keys ?? {};
  const requested = prefs.podcast_stt?.provider ?? "xai";
  const effective = effectivePodcastSttProvider(requested, keys);
  const [podcastSttProvider, setPodcastSttProvider] = useState(effective);
  const [podcastSttAutoSelected, setPodcastSttAutoSelected] = useState(effective !== requested ? { from: requested, to: effective } : null);
  const savedSttModel = prefs.podcast_stt?.model || "";
  const [podcastSttModel, setPodcastSttModel] = useState(effective === "gemini"
    ? (requested === effective && !savedSttModel.includes("/") && savedSttModel) || DEFAULT_AI_MODEL
    : (requested === effective && savedSttModel.includes("/") && savedSttModel) || "openai/gpt-4o-mini-transcribe");
  const provider = effectivePodcastSttProvider(podcastSttProvider, keys);
  const draft = {
    podcast_stt: {
      provider, model: provider === "xai" ? undefined : provider === "gemini"
        ? (!podcastSttModel.includes("/") && podcastSttModel.trim()) || DEFAULT_AI_MODEL
        : podcastSttModel.trim() || "openai/gpt-4o-mini-transcribe"
    }
  };
  return <PreferenceForm draft={draft} initial={{ podcast_stt: prefs.podcast_stt }} onSaved={() => { setPodcastSttProvider(provider); setPodcastSttAutoSelected(null); }}>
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
            {provider === "xai" ? "xAI direct" : provider === "gemini" ? "Gemini native" : "OpenRouter"}{podcastSttKeyAvailable(provider, keys) ? " ✓" : ""}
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
      <p className="text-[11px] text-muted-foreground">No shared GoodBrief key is ever used. A checkmark marks a saved compatible key; if the selected provider has no key, GoodBrief uses the first saved provider in this order: xAI, Gemini, OpenRouter. Direct xAI receives the original public RSS audio URL. Gemini temporarily uploads up to 200 MB through your native Files API and deletes the file after transcription. OpenRouter receives base64 audio, capped at 100 MB for OpenAI models and 25 MB for other models. Timestamp and speaker detail varies by model. The key-coverage test validates credentials; it does not test audio transcription.</p>
    </div>
    <SettingsLink panel="connections" sub="provider-keys">Manage provider keys</SettingsLink>
  </PreferenceForm>;
}
