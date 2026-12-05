import { newsletters, legacyRecapFor } from "@/adapters/registry";
import { useState } from "react";
import { ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import { AI_FEATURES, AVAILABLE_MODELS, BUILT_IN_RECAPS, DEFAULT_AI_MODEL } from "@/lib/preferencesApi";
import { recapApi, type Edition } from "@/lib/recapModulesApi";
import { Button } from "@/components/ui/button";
import { ModelSelect } from "../../ModelSelect";
import PreferenceForm, { type EditorData } from "./PreferenceForm";
import SettingsLink from "../SettingsLink";

function EditionModel({ initial, fallback }: { initial: Edition; fallback: string }) {
  const [edition, setEdition] = useState(initial);
  const [model, setModel] = useState(initial.model ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function save() {
    setBusy(true); setMessage("");
    try {
      await recapApi.updateEdition(edition, { model: model || null });
      const row = (await recapApi.editions()).find(e => e.id === edition.id);
      if (!row) throw new Error("Edition unavailable");
      setEdition(row); setModel(row.model ?? ""); setMessage("Model saved.");
    } catch { setMessage("Could not confirm the change. Reopen settings to reload this edition."); }
    finally { setBusy(false); }
  }
  return <fieldset disabled={busy} className="space-y-2 border-b pb-3"><legend>{edition.label}</legend>
    <ModelSelect value={model || fallback} defaultModel={fallback} onChange={setModel} />
    <div className="flex items-center gap-2"><Button variant="ghost" disabled={!model} onClick={() => setModel("")}>Use default model</Button>
      <Button variant="outline" onClick={save} disabled={model === (edition.model ?? "")}>Save edition model</Button></div>
    <p role="status" className="text-xs">{message}</p>
  </fieldset>;
}

export default function FeatureSettings({ prefs, defaults, editions, featureModels }: EditorData & { editions: Edition[]; featureModels: boolean }) {
  const [models, setModels] = useState(prefs.model_preferences ?? {});
  const modelDefaults = defaults.models;
  const promptDefaults = defaults.prompts;
  const [featureCustomPrompts, setFeatureCustomPrompts] = useState(prefs.custom_prompts ?? {});
  const [expandedPrompt, setExpandedPrompt] = useState<string | null>(null);
  const geminiGroundingKey = prefs.api_keys?.gemini_grounding || "";
  const geminiKey = prefs.api_keys?.gemini || "";
  const geminiFreeTier = prefs.api_keys?.gemini_free_tier ?? !prefs.api_keys?.gemini_grounding_capable;
  const [appliedScenario, setAppliedScenario] = useState<string | null>(null);
  // Setup scenarios: one click configures every feature's model to match the
  // chosen key strategy. Slot states: ok | cost (small per-use fee) | off.
  const SCENARIOS: { id: string; title: string; badge?: string; note: string; slots: [string, "ok" | "cost" | "off", string?][] }[] = [
    {
      id: "gemini_free_or_search", title: "Gemini free + OpenRouter search", badge: "Recommended · tested", note: "Free Gemini key for ordinary text and video; grounded features run on DeepSeek v4 Flash via OpenRouter, which can also serve as a quota fallback. The ~ alias tracks the latest snapshot. Needs: Gemini + OpenRouter key.",
      slots: [["Text-AI", "ok", "free"], ["Web search", "ok", "~$0.001/search via OpenRouter"], ["YouTube", "ok", "free"]]
    },
    {
      id: "gemini_free", title: "Gemini Free Tier", badge: "Tested", note: "One free Gemini key (AI Studio, no billing). Needs: Gemini key.",
      slots: [["Text-AI", "ok", "free"], ["Web search", "off", "not available"], ["YouTube", "ok", "free"]]
    },
    {
      id: "gemini_paid", title: "Gemini with billing", badge: "Tested", note: "One billing-enabled Gemini key provides full coverage. Actual quotas and charges follow your Google AI account. Needs: Gemini key with billing.",
      slots: [["Text-AI", "cost", "provider pricing"], ["Web search", "cost", "provider pricing"], ["YouTube", "cost", "provider pricing"]]
    },
  ];
  const applyScenario = (id: string) => {
    const next: Record<string, string> = {};
    // Article/story chat (including Fact-check), story search, and article
    // summaries are grounded call sites; this scenario points their shared
    // preference keys at OpenRouter.
    const SEARCH_FEATURES = ["article_ai_chat", "article_content", "dataset_enrichment"];
    for (const f of AI_FEATURES) {
      if (f.usesRecapModel) continue;
      next[f.id] = !f.nativeOnly && id === "gemini_free_or_search" && SEARCH_FEATURES.includes(f.id)
        ? "~deepseek/deepseek-v4-flash-latest"
        : modelDefaults[f.id] || f.defaultModel;
    }
    for (const recap of BUILT_IN_RECAPS) next[recap.id] = modelDefaults[recap.id] || modelDefaults.digest || DEFAULT_AI_MODEL;
    for (const [recapId, recap] of Object.entries(prefs.recaps ?? {})) {
      if (recap.isCustom) next[recapId] = modelDefaults[recapId] || modelDefaults.digest || DEFAULT_AI_MODEL;
    }
    for (const { prompt } of newsletters) next[prompt.id] = modelDefaults[prompt.id] || DEFAULT_AI_MODEL;
    setModels((prev) => ({ ...prev, ...next }));
    setAppliedScenario(id);
  };
  return <PreferenceForm draft={featureModels ? { model_preferences: models } : { custom_prompts: featureCustomPrompts }}>
    {featureModels && <details><summary className="cursor-pointer">Model setup presets</summary>
      <div className="grid sm:grid-cols-2 gap-2.5 mb-5">
        {SCENARIOS.map((sc) => (
          <button key={sc.id} onClick={() => applyScenario(sc.id)}
            className={`text-left rounded-xl border p-3 transition-colors ${appliedScenario === sc.id ? "border-primary bg-primary/5" : "border-border hover:border-muted-foreground"}`}>
            <div className="flex items-center gap-2 mb-1.5">
              <p className="text-sm font-semibold">{sc.title}</p>
              {sc.badge && <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-primary text-primary-foreground">{sc.badge}</span>}
            </div>
            <div className="space-y-0.5 mb-1.5">
              {sc.slots.map(([label, state, note]) => (
                <div key={label} className="flex items-center gap-1.5 text-xs">
                  <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${state === "ok" ? "bg-green-600" : state === "cost" ? "bg-amber-500" : "bg-red-400"}`} />
                  <span className={state === "off" ? "text-red-500" : "text-muted-foreground"}>{label}{note ? ` — ${note}` : ""}</span>
                </div>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground">{sc.note}</p>
          </button>
        ))}
      </div>
      {appliedScenario && <p className="text-sm">Save the feature models here.
        {" "}<SettingsLink panel="connections" sub="provider-keys">Set the Gemini billing capability</SettingsLink>
        {" "}and <SettingsLink panel="models" sub="fallbacks">review the fallback rules</SettingsLink> for this setup.</p>}
    </details>}
    <p className="text-sm"><SettingsLink panel="recaps" sub="editions">Recap editions</SettingsLink> · <SettingsLink panel="connections" sub="provider-keys">Provider keys</SettingsLink></p>
    {featureModels && editions.map(e => <EditionModel key={e.id} initial={e} fallback={models[e.key] || modelDefaults[e.key] || modelDefaults.digest || DEFAULT_AI_MODEL} />)}
    {featureModels && [...(editions.length ? [] : [...BUILT_IN_RECAPS, ...Object.entries(prefs.recaps ?? {}).filter(([, r]) => r.isCustom).map(([id, r]) => ({ id, label: r.label || id }))]),
    { id: "youtube_summary", label: "YouTube Episode Brief" }, { id: "podcast_summary", label: "Podcast Episode Brief" }].map(({ id, label }) =>
      <div key={id}><label className="text-sm font-medium">{label}</label><ModelSelect featureId={id}
        defaultModel={modelDefaults[id] || DEFAULT_AI_MODEL} value={models[id] || modelDefaults[id] || DEFAULT_AI_MODEL}
        onChange={v => setModels(prev => ({ ...prev, [id]: v }))} /></div>)}
    {newsletters.map(({ prompt }) => (
      <div key={prompt.id} className="border-b border-border overflow-hidden">
        <button
          onClick={() => setExpandedPrompt(expandedPrompt === prompt.id ? null : prompt.id)}
          className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-secondary/50 transition-colors"
        >
          {expandedPrompt === prompt.id ? <ChevronDown className="w-4 h-4 text-muted-foreground flex-shrink-0" /> : <ChevronRight className="w-4 h-4 text-muted-foreground flex-shrink-0" />}
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium truncate">{prompt.label}</p>
            <p className="text-xs text-muted-foreground truncate">{prompt.description}</p>
          </div>
          {featureCustomPrompts[prompt.id] && (
            <span className="text-xs text-primary bg-primary/10 px-2 py-0.5 rounded-full flex-shrink-0">Custom</span>
          )}
          <span className="text-xs text-muted-foreground bg-secondary px-2 py-0.5 rounded-full flex-shrink-0 max-w-[120px] truncate">
            {AVAILABLE_MODELS.find(m => m.value === (models[prompt.id] || modelDefaults[prompt.id] || DEFAULT_AI_MODEL))?.label?.replace(/ ⚠️.*/, "") || (models[prompt.id] || modelDefaults[prompt.id] || DEFAULT_AI_MODEL)}
          </span>
        </button>
        {expandedPrompt === prompt.id && (
          <div className="px-4 pb-4 space-y-3 border-t border-border pt-3">
            {featureModels ? (
              <div>
                <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block mb-1.5">AI Model</label>
                <ModelSelect
                  value={models[prompt.id] || modelDefaults[prompt.id] || DEFAULT_AI_MODEL}
                  featureId={prompt.id}
                  defaultModel={modelDefaults[prompt.id] || DEFAULT_AI_MODEL}
                  onChange={(v) => setModels((prev) => ({ ...prev, [prompt.id]: v }))}
                />
              </div>
            ) : <>
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {featureCustomPrompts[prompt.id] ? "Custom Prompt (override)" : "Default Prompt"}
                </label>
                {featureCustomPrompts[prompt.id] && (
                  <button
                    onClick={() => setFeatureCustomPrompts(prev => ({ ...prev, [prompt.id]: "" }))}
                    className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <RotateCcw className="w-3 h-3" /> Reset to default
                  </button>
                )}
              </div>
              <textarea
                value={featureCustomPrompts[prompt.id] || promptDefaults[prompt.id] || prompt.fallback}
                onChange={(e) => {
                  const val = e.target.value;
                  const defaultPrompt = promptDefaults[prompt.id] || prompt.fallback;
                  setFeatureCustomPrompts(prev => ({ ...prev, [prompt.id]: val === defaultPrompt ? "" : val }));
                }}
                rows={12}
                className="w-full text-xs bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono resize-y leading-relaxed"
              />
              <p className="text-xs text-muted-foreground">{prompt.help}</p>
            </>}
          </div>
        )}
      </div>
    ))}
    {AI_FEATURES.filter(f => !legacyRecapFor(f.id) && !["digest", "youtube_summary", "podcast_summary"].includes(f.id)).map((feature) => {
      const isExpanded = expandedPrompt === feature.id;
      const defaultPrompt = promptDefaults[feature.id] || feature.prompt;
      return (
        <div key={feature.id} className="border-b border-border overflow-hidden">
          <button
            onClick={() => setExpandedPrompt(isExpanded ? null : feature.id)}
            className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-secondary/50 transition-colors"
          >
            {isExpanded ? <ChevronDown className="w-4 h-4 text-muted-foreground flex-shrink-0" /> : <ChevronRight className="w-4 h-4 text-muted-foreground flex-shrink-0" />}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <p className="text-sm font-medium truncate">{feature.label}</p>
                {feature.requiresWebSearch && (
                  <span className="text-[9px] uppercase tracking-wide text-amber-700 dark:text-amber-300 bg-amber-100 dark:bg-amber-950/50 px-1.5 py-0.5 rounded-full flex-shrink-0">{["dataset_enrichment", "article_ai_chat"].includes(feature.id) ? "Conditional web search" : "Grounded search"}</span>
                )}
              </div>
              <p className="text-xs text-muted-foreground truncate">{feature.description}</p>
            </div>
            <span className="text-xs text-muted-foreground bg-secondary px-2 py-0.5 rounded-full flex-shrink-0 max-w-[120px] truncate">
              {feature.usesRecapModel
                ? "Recap model"
                : AVAILABLE_MODELS.find(m => m.value === (models[feature.id] || modelDefaults[feature.id] || feature.defaultModel))?.label?.replace(/ ⚠️.*/, "") || models[feature.id] || modelDefaults[feature.id] || feature.defaultModel}
            </span>
          </button>
          {isExpanded && (
            <div className="px-4 pb-4 space-y-3 border-t border-border pt-3">
              {feature.id === "story_clusters" && <SettingsLink panel="reading" sub="top-stories">Top Stories settings</SettingsLink>}
              {featureModels ? <>
                {feature.requiresWebSearch && (
                  <div className="rounded-lg border border-amber-300/60 bg-amber-50/60 dark:bg-amber-950/20 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                    {feature.id === "dataset_enrichment" ? "Used only when a story permits external research. GoodBrief-only stories do not search the web." : feature.id === "article_ai_chat" ? "Article chat uses web search. Story Discuss follows its source policy; Story Edit proposes configuration changes without web search." : "This feature uses grounded web search."} Grounded calls through native Gemini require a billing-enabled key; an ordinary free-tier key is never used for search. OpenRouter uses the paid web-search plugin.
                  </div>
                )}
                {/* Model selector, unless runtime intentionally inherits each recap's model. */}
                {feature.usesRecapModel ? (
                  <div className="rounded-lg bg-secondary px-3 py-2.5 text-xs text-muted-foreground">
                    Uses the model selected for the recap being generated, including that model's user-key and automatic fallback policy.
                  </div>
                ) : (
                  <div>
                    <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block mb-1.5">AI Model</label>
                    <ModelSelect
                      value={models[feature.id] || modelDefaults[feature.id] || feature.defaultModel}
                      featureId={feature.id}
                      defaultModel={modelDefaults[feature.id] || feature.defaultModel}
                      onChange={(v) => setModels((prev) => ({ ...prev, [feature.id]: v }))}
                    />
                    {["story_summary", "dataset_enrichment"].includes(feature.id) && (
                      <p className="mt-1.5 text-xs text-muted-foreground">
                        Default for all stories. Override for one story in its Monitoring settings.
                      </p>
                    )}
                    {["story_summary", "dataset_enrichment"].includes(feature.id) && (
                      <p className="mt-1.5 text-xs text-muted-foreground">
                        {String(models[feature.id] || modelDefaults[feature.id] || feature.defaultModel).startsWith('gemini')
                          ? <>Gemini story research always starts on a paid-capable key, including planning and report writing.
                            {' '}Key route{geminiGroundingKey.trim() || (geminiKey.trim() && !geminiFreeTier) ? '' : ' required'}:
                            {' '}{geminiGroundingKey.trim() ? 'Paid Gemini key' : geminiKey.trim() && !geminiFreeTier ? 'Main Gemini key (marked non-free-tier)' : 'No paid-capable Gemini key configured'}.
                            {' '}Never falls back to the free main key. Configured OpenRouter quota fallback still applies.</>
                          : <>Uses your OpenRouter key. Native Gemini’s paid-key requirement does not apply to this selected model.</>}
                        {' '}<SettingsLink panel="connections" sub="provider-keys">Manage API keys</SettingsLink>
                        {' '}Routing reflects these Settings values; save any changes to apply them.
                      </p>
                    )}
                    {feature.id === "article_ai_chat" && (
                      <p className="mt-1.5 text-xs text-muted-foreground">
                        Used for article conversations, story Discuss, and Edit proposals. Story edits always require your confirmation.
                      </p>
                    )}
                  </div>
                )}
                <SettingsLink panel="models" sub="prompts">Edit feature prompts</SettingsLink>
              </> : <>
                <SettingsLink panel="models" sub="features">Choose feature model</SettingsLink>
                {feature.customizable ? (
                  <>
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          {featureCustomPrompts[feature.id] ? "Custom Prompt (override)" : "System Prompt (default)"}
                        </label>
                        {featureCustomPrompts[feature.id] && (
                          <button
                            onClick={() => setFeatureCustomPrompts((prev) => ({ ...prev, [feature.id]: "" }))}
                            className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                          >
                            <RotateCcw className="w-3 h-3" /> Reset to default
                          </button>
                        )}
                      </div>
                      <textarea
                        value={featureCustomPrompts[feature.id] || defaultPrompt}
                        onChange={(e) => {
                          const val = e.target.value;
                          setFeatureCustomPrompts((prev) => ({
                            ...prev,
                            [feature.id]: val === defaultPrompt ? "" : val,
                          }));
                        }}
                        rows={10}
                        className="w-full text-xs bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono resize-y leading-relaxed"
                      />
                      {!featureCustomPrompts[feature.id] && (
                        <p className="text-xs text-muted-foreground mt-1">Edit to override the default prompt.</p>
                      )}
                      {feature.id === "story_summary" && (
                        <p className="mt-1.5 text-xs text-muted-foreground">
                          Sets report style and depth. Sources, schedule, notification criteria and recap inclusion belong in each story’s Monitoring settings.
                        </p>
                      )}
                      {feature.id === "dataset_enrichment" && (
                        <p className="mt-1.5 text-xs text-muted-foreground">
                          Guides report research. Chart lookups follow each chart’s definition; web access is controlled in Monitoring, not by this prompt.
                        </p>
                      )}
                    </div>
                    <div>
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">Context Provided</h4>
                      <p className="text-xs text-foreground/80 bg-secondary rounded-lg p-3 leading-relaxed">
                        {feature.contextDescription}
                      </p>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">System Prompt</h4>
                      <pre className="text-xs text-foreground/80 bg-secondary rounded-lg p-3 whitespace-pre-wrap font-mono leading-relaxed max-h-48 overflow-y-auto">
                        {defaultPrompt}
                      </pre>
                    </div>
                    <div>
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">Context Provided</h4>
                      <p className="text-xs text-foreground/80 bg-secondary rounded-lg p-3 leading-relaxed">
                        {feature.contextDescription}
                      </p>
                    </div>
                  </>
                )}
              </>}
            </div>
          )}
        </div>
      );
    })}
  </PreferenceForm>;
}
