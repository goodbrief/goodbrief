import { useEffect, useRef, useState } from "react";
import { GEMINI_TTS_MODELS, listTtsVoices, modernGeminiTts, previewTts, type TtsSettings as Settings, type TtsVoice } from "@/lib/ttsApi";

const field = "w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none focus-visible:ring-2 focus-visible:ring-primary";
const button = "px-3 py-2 rounded-lg text-sm bg-secondary text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50";
const styles = [
  ["", "Natural (no direction)"],
  ["Calm, clear newsreader.", "Calm briefing"],
  ["Warm newsreader, brisk pace, clear numbers.", "Brisk briefing"],
  ["Warm, conversational, relaxed pace.", "Relaxed conversation"],
];

export function TtsSettings({ value, onChange }: { value: Settings; onChange: (value: Settings) => void }) {
  const provider = value.provider || "auto";
  const model = value.model || "gemini-3.1-flash-tts-preview";
  const modern = provider === "gemini" && modernGeminiTts(model);
  const launchPricing = Date.now() < Date.UTC(2027, 0, 1);
  const [search, setSearch] = useState("");
  const [language, setLanguage] = useState("");
  const [accent, setAccent] = useState("");
  const [voices, setVoices] = useState<TtsVoice[]>([]);
  const [nextPage, setNextPage] = useState<string>();
  const [loaded, setLoaded] = useState(false);
  const [searching, setSearching] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState("");
  const [previewText, setPreviewText] = useState("Here is your GoodBrief morning briefing. Today, we look at technology, business, and the stories that matter to you.");
  const [audioUrl, setAudioUrl] = useState("");
  const previewId = useRef(0), searchId = useRef(0);
  const [customStyle, setCustomStyle] = useState(false);
  const set = (partial: Partial<Settings>) => onChange({ ...value, ...partial });

  useEffect(() => () => { if (audioUrl) URL.revokeObjectURL(audioUrl); }, [audioUrl]);
  useEffect(() => {
    previewId.current++; setAudioUrl(""); setPreviewing(false); setError("");
  }, [provider, model, value.voice, value.style, previewText]);
  useEffect(() => () => { previewId.current++; searchId.current++; }, []);
  useEffect(() => {
    searchId.current++; setVoices([]); setLoaded(false); setNextPage(undefined); setSearching(false);
  }, [search, language, accent, provider, model]);

  async function browse(more = false) {
    const id = ++searchId.current;
    setSearching(true); setError("");
    try {
      const result = await listTtsVoices({ search, language, accent, ...(more ? { page_token: nextPage } : {}) });
      if (id !== searchId.current) return;
      setVoices(previous => more ? [...previous, ...result.voices] : result.voices);
      setNextPage(result.next_page_token); setLoaded(true);
    } catch (e) { if (id === searchId.current) setError((e as Error).message); }
    finally { if (id === searchId.current) setSearching(false); }
  }
  async function preview() {
    const id = ++previewId.current;
    setPreviewing(true); setAudioUrl(""); setError("");
    try {
      const blob = await previewTts(value, previewText);
      if (id === previewId.current) setAudioUrl(URL.createObjectURL(blob));
    } catch (e) { if (id === previewId.current) setError((e as Error).message); }
    finally { if (id === previewId.current) setPreviewing(false); }
  }

  return <section className="space-y-3 pt-3 border-t border-border" aria-labelledby="recap-speech-title">
    <h3 id="recap-speech-title" className="text-sm font-medium">Generated recap text-to-speech</h3>
    <p className="text-xs text-muted-foreground">Read recaps aloud. Changes apply to newly generated audio, not existing recordings. Nothing changes until you save.</p>
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" aria-label="Speech provider">
      {(["auto", "xai", "gemini", "openrouter"] as const).map(p => <button type="button" key={p} aria-pressed={provider === p}
        onClick={() => { if (p !== provider) onChange(p === "auto" ? {} : { provider: p }); }}
        className={`${button} ${provider === p ? "!bg-primary !text-primary-foreground" : ""}`}>
        {p === "auto" ? "Auto" : p === "xai" ? "xAI" : p === "gemini" ? "Gemini" : "OpenRouter"}
      </button>)}
    </div>
    {provider === "auto" ? <p className="text-xs text-muted-foreground">Uses the first saved compatible key: xAI, Gemini, then OpenRouter. Existing provider defaults remain unchanged. Select a provider to customize its voice and model.</p> : <>
      {provider === "gemini" && <div>
        <label htmlFor="tts-model" className="block text-sm mb-1">Speech model</label>
        <select id="tts-model" className={field} value={value.model || ""} onChange={e => set({ model: e.target.value || undefined, style: modernGeminiTts(e.target.value) ? value.style : undefined, ...(modernGeminiTts(e.target.value) ? {} : { voice: undefined }) })}>
          <option value="">Use existing default (Gemini 3.1 Flash TTS Preview)</option>
          {GEMINI_TTS_MODELS.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
          {value.model && !GEMINI_TTS_MODELS.some(m => m.id === value.model) && <option value={value.model}>{value.model} (saved model)</option>}
        </select>
        <p className="text-xs text-muted-foreground mt-1">3.8 Flash-Lite favors cost; Flash favors expressive narration. Selecting either is optional.</p>
      </div>}
      {provider === "openrouter" && <div><label htmlFor="tts-or-model" className="block text-sm mb-1">Audio-output model</label>
        <input id="tts-or-model" className={field} value={value.model || ""} maxLength={160} placeholder="openai/gpt-audio-mini" onChange={e => set({ model: e.target.value || undefined })}/>
        <p className="text-xs text-muted-foreground mt-1">Must support streaming PCM16 audio output. This is not a transcription model.</p>
      </div>}
      <div><label htmlFor="tts-voice" className="block text-sm mb-1">Voice ID</label>
        <input id="tts-voice" className={field} value={value.voice || ""} maxLength={160} placeholder={provider === "xai" ? "ara" : provider === "gemini" ? "Kore" : "alloy"} onChange={e => set({ voice: e.target.value || undefined })}/>
        {provider === "gemini" && !modern && <p className="text-xs text-muted-foreground mt-1">Existing voices such as Kore and Puck work here. Choose a 3.8 model for the expanded library and delivery styles.</p>}
      </div>
      {modern && <>
        <details className="border-y border-border py-3">
          <summary className="cursor-pointer text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">Browse Gemini voices</summary>
          <div className="space-y-2 mt-3">
            <p className="text-xs text-muted-foreground">Live prebuilt catalog, using your saved Gemini key. Accent is part of voice selection; style changes delivery. Save a newly entered key before browsing.</p>
            <label className="block text-xs">Voice name or description<input className={field} value={search} maxLength={100} onChange={e => setSearch(e.target.value)} placeholder="e.g. warm, narrator"/></label>
            <div className="grid sm:grid-cols-2 gap-2">
              <label className="text-xs">Language code (optional)<input className={field} value={language} maxLength={100} onChange={e => setLanguage(e.target.value)} placeholder="e.g. en-US, de-DE"/></label>
              <label className="text-xs">Accent (optional)<input className={field} value={accent} maxLength={100} onChange={e => setAccent(e.target.value)} placeholder="e.g. British"/></label>
            </div>
            <button type="button" className={button} disabled={searching} onClick={() => browse()}>{searching ? "Loading voices…" : "Search voices"}</button>
            <ul className="max-h-64 overflow-y-auto divide-y divide-border" aria-label="Voice results">
              {voices.map(v => <li key={v.id}><button type="button" className="w-full text-left py-2 px-1 hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary" aria-pressed={value.voice === v.id} onClick={() => set({ voice: v.id })}>
                <span className="text-sm font-medium">{v.name}{value.voice === v.id ? " ✓" : ""}</span><span className="text-xs text-muted-foreground ml-2">{[v.language, v.accent].filter(Boolean).join(" · ")}</span>
                <span className="block text-xs text-muted-foreground">{v.description}</span>
              </button></li>)}
            </ul>
            {loaded && !voices.length && <p className="text-xs text-muted-foreground">No matching voices. Try clearing the language or accent filter.</p>}
            {nextPage && <button type="button" className={button} disabled={searching} onClick={() => browse(true)}>Load more voices</button>}
          </div>
        </details>
        <div><label htmlFor="tts-style" className="block text-sm mb-1">Delivery style</label>
          <select id="tts-style" className={field} value={customStyle || !styles.some(([s]) => s === (value.style || "")) ? "custom" : value.style || ""}
            onChange={e => { setCustomStyle(e.target.value === "custom"); if (e.target.value !== "custom") set({ style: e.target.value || undefined }); }}>
            {styles.map(([s, label]) => <option key={s} value={s}>{label}</option>)}<option value="custom">Custom direction</option>
          </select>
          {(customStyle || (!!value.style && !styles.some(([s]) => s === value.style))) && <input aria-label="Custom delivery direction" className={`${field} mt-2`} maxLength={300} value={value.style || ""} onChange={e => set({ style: e.target.value || undefined })} placeholder="e.g. Calm, deliberate pace, emphasize numbers."/>}
          <p className="text-xs text-muted-foreground mt-1">Short delivery instructions only, not spoken aloud. Pace is a model direction, not an exact speed setting. The recap's language is preserved; voice selection does not translate it.</p>
        </div>
      </>}
      {provider === "gemini" && <div className="space-y-2">
        <label htmlFor="tts-preview-text" className="block text-sm">Preview text</label>
        <textarea id="tts-preview-text" className={field} rows={2} maxLength={400} value={previewText} onChange={e => setPreviewText(e.target.value)}/>
        <p className="text-xs text-muted-foreground">Preview uses the selections above and your saved main Gemini key, without saving these settings. It sends this text to Google, counts toward your usage/caps, and is not published or saved as recap audio. No shared key or paid-key fallback.</p>
        {modern && <p className="text-xs text-muted-foreground">Published standard paid audio rates{launchPricing ? " through Dec 31, 2026" : ""}: Flash-Lite ${launchPricing ? "6" : "12"} / million output tokens; Flash ${launchPricing ? "9" : "18"}, plus text input.{launchPricing ? " Rates double Jan 1, 2027." : ""} Free-tier quota may apply. Actual cost depends on returned tokens. <a href="https://ai.google.dev/gemini-api/docs/pricing" target="_blank" rel="noopener noreferrer" className="underline">Current Google pricing</a></p>}
        <button type="button" className={button} disabled={previewing || !previewText.trim() || !GEMINI_TTS_MODELS.some(m => m.id === model)} onClick={preview}>{previewing ? "Generating preview…" : "Generate voice preview (uses quota)"}</button>
        {audioUrl && <audio aria-label="Generated voice preview" className="w-full" controls src={audioUrl}/>}
      </div>}
      <p className="text-xs text-muted-foreground">{provider === "xai" ? "Uses your saved xAI key from API Keys. xAI voice defaults to ara; no Gemini model or style settings apply." : provider === "openrouter" ? "Uses your OpenRouter key. Voice support depends on the selected audio model." : "Uses your main Gemini key. Recap audio is generated only when requested."} No shared GoodBrief key is used.</p>
    </>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </section>;
}
