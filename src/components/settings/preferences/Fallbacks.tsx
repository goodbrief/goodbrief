import { useState } from "react";
import { AVAILABLE_MODELS } from "@/lib/preferencesApi";
import { Switch } from "@/components/ui/switch";
import PreferenceForm, { type EditorData } from "./PreferenceForm";
import SettingsLink from "../SettingsLink";

export default function Fallbacks({ prefs }: EditorData) {
  const geminiGroundingKey = prefs.api_keys?.gemini_grounding || "";
  const geminiKey = prefs.api_keys?.gemini || "";
  const geminiFreeTier = prefs.api_keys?.gemini_free_tier ?? !prefs.api_keys?.gemini_grounding_capable;
  const openRouterKey = prefs.api_keys?.openrouter || "";
  const [geminiPaidOn429, setGeminiPaidOn429] = useState(!!geminiGroundingKey && !!prefs.ai_fallback?.gemini_paid_on_429);
  const [openRouterFallbackModel, setOpenRouterFallbackModel] = useState(prefs.ai_fallback?.openrouter_model || "");
  const [openRouterOn429, setOpenRouterOn429] = useState(!!openRouterKey && (prefs.ai_fallback?.openrouter_on_429 ?? !!openRouterFallbackModel));
  return <PreferenceForm draft={{ ai_fallback: { gemini_paid_on_429: geminiPaidOn429, openrouter_on_429: openRouterOn429, openrouter_model: openRouterFallbackModel.trim() || undefined } }}>
    <div id="openrouter-fallback-models" className="pt-3 border-t border-border space-y-3">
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
            {!geminiGroundingKey && <p className="text-xs text-amber-600 mt-1">Add a paid Gemini key in Connections to enable this.</p>}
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
              {!openRouterKey && <p className="text-xs text-amber-600 mt-1">Add an OpenRouter key in Connections to enable this.</p>}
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
                list="fallback-options"
                value={openRouterFallbackModel}
                onChange={(e) => setOpenRouterFallbackModel(e.target.value)}
                placeholder="~deepseek/deepseek-v4-flash-latest"
                className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
              />
              <datalist id="fallback-options">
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
    <SettingsLink panel="connections" sub="provider-keys">Manage provider keys</SettingsLink>
  </PreferenceForm>;
}
