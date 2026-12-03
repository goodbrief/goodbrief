import { useState } from "react";
import { AVAILABLE_MODELS, AI_FEATURES } from "@/lib/preferencesApi";

/**
 * Model picker used everywhere a model can be chosen. Shows the managed Gemini variants in a
 * dropdown plus an "OpenRouter model (custom)…" option that reveals a free-text field for any
 * namespaced OpenRouter model (vendor/model). OpenRouter models route through the backend's
 * provider-agnostic LLM layer and require the user's OpenRouter key (set in API Keys).
 */
export function ModelSelect({
  value,
  defaultModel,
  onChange,
  featureId,
}: {
  value: string;
  defaultModel: string;
  onChange: (v: string) => void;
  featureId?: string; // accepted for call-site compatibility; not used
}) {
  const nativeOnly = !!AI_FEATURES.find((f) => f.id === featureId)?.nativeOnly;
  const options = nativeOnly ? AVAILABLE_MODELS.filter((m) => !m.value.includes("/")) : AVAILABLE_MODELS;
  const known = AVAILABLE_MODELS.some((m) => m.value === value);
  // Derived, not init-only state: the saved value often arrives AFTER first
  // render (async prefs load), and a custom slug must flip the field open then.
  const [customSelected, setCustomSelected] = useState(false);
  const custom = customSelected || (!!value && !known);
  const setCustom = setCustomSelected;
  return (
    <div className="space-y-1.5">
      <select
        value={custom ? "__openrouter__" : (value || defaultModel)}
        onChange={(e) => {
          if (e.target.value === "__openrouter__") setCustom(true);
          else {
            setCustom(false);
            onChange(e.target.value);
          }
        }}
        className="w-full text-xs bg-secondary rounded-lg px-3 py-2 outline-none ring-1 ring-transparent focus:ring-primary appearance-none cursor-pointer text-foreground"
      >
        {options.map((m) => (
          <option key={m.value} value={m.value}>
            {m.label}{m.value === defaultModel ? " (default)" : ""}
          </option>
        ))}
        {!nativeOnly && <option value="__openrouter__">OpenRouter model (custom)…</option>}
      </select>
      {nativeOnly && (
        <p className="text-[11px] text-muted-foreground">
          OpenRouter models aren't available here — video analysis requires the native Gemini API.
        </p>
      )}
      {featureId==="attachment_ocr"&&<p className="text-[11px] text-muted-foreground">Choose Gemini or an OpenRouter model with image input and structured output, such as a vision-capable Mistral model. Dedicated OCR-service names are not OpenRouter chat-model IDs.</p>}
      {custom && (
        <div className="space-y-1">
          <input
            type="text"
            value={!known ? value : ""}
            onChange={(e) => onChange(e.target.value.trim())}
            placeholder="e.g. openai/gpt-5.2, anthropic/claude-sonnet-4.6, x-ai/grok-4"
            className="w-full text-xs bg-secondary rounded-lg px-3 py-2 outline-none ring-1 ring-transparent focus:ring-primary font-mono text-foreground"
          />
          <p className="text-[10px] text-muted-foreground">
            Format <code className="bg-secondary px-1 rounded">vendor/model</code> — e.g. <code className="bg-secondary px-1 rounded">x-ai/grok-4.3</code>, <code className="bg-secondary px-1 rounded">openai/gpt-5.2</code>, <code className="bg-secondary px-1 rounded">anthropic/claude-sonnet-4.6</code>. Uses your OpenRouter key (API Keys). Browse at{" "}
            <a href="https://openrouter.ai/models" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">openrouter.ai/models</a>.
          </p>
        </div>
      )}
    </div>
  );
}
