import { usageKeyLabel } from "./usageKeyLabel";
import { errorMessage } from "@/lib/errorMessage";
import { useState } from "react";
import { Eye, EyeOff, ExternalLink, Play, Loader2 } from "lucide-react";
import { http } from "@/lib/http";
import { useToast } from "@/hooks/use-toast";
import PreferenceForm, { type EditorData } from "./PreferenceForm";
import SettingsLink from "../SettingsLink";

export default function ProviderKeys({ prefs }: EditorData) {
  const { toast } = useToast();
  const [geminiKey, setGeminiKey] = useState(prefs.api_keys?.gemini ?? "");
  const [geminiFreeTier, setGeminiFreeTier] = useState(prefs.api_keys?.gemini_free_tier ?? !prefs.api_keys?.gemini_grounding_capable);
  const [geminiGroundingKey, setGeminiGroundingKey] = useState(prefs.api_keys?.gemini_grounding ?? "");
  const [youtubeKey, setYoutubeKey] = useState(prefs.api_keys?.youtube ?? "");
  const [xBearerKey, setXBearerKey] = useState(prefs.api_keys?.x_bearer ?? "");
  const [openRouterKey, setOpenRouterKey] = useState(prefs.api_keys?.openrouter ?? "");
  const [showOpenRouterKey, setShowOpenRouterKey] = useState(false);
  const [brightDataKey, setBrightDataKey] = useState(prefs.api_keys?.brightdata ?? "");
  const [brightDataZone, setBrightDataZone] = useState(prefs.api_keys?.brightdata_zone ?? "web_unlocker1");
  const [showBrightDataKey, setShowBrightDataKey] = useState(false);
  const [firecrawlKey, setFirecrawlKey] = useState(prefs.api_keys?.firecrawl ?? "");
  const [showFirecrawlKey, setShowFirecrawlKey] = useState(false);
  const [xaiKey, setXaiKey] = useState(prefs.api_keys?.xai ?? "");
  const [showXaiKey, setShowXaiKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [showXKey, setShowXKey] = useState(false);
  const [showYoutubeKey, setShowYoutubeKey] = useState(false);
  type CoverageSlot = { slot: string; model: string; status: "ok" | "warning" | "error"; ms: number; detail?: string };
  type CoverageRouteStep = { when: string; provider: string; model: string; key_id: string; tier: string; probe?: CoverageSlot };
  type CoverageRoute = { label: string; steps: CoverageRouteStep[]; unavailable?: string };
  const [coverage, setCoverage] = useState<{ text: CoverageSlot; search: CoverageSlot; youtube: CoverageSlot; podcast: CoverageSlot; x: CoverageSlot; routing?: CoverageRoute[] } | null>(null);
  const [coverageRunning, setCoverageRunning] = useState(false);
  const runCoverageTest = async () => {
    setCoverageRunning(true);
    try {
      setCoverage(await http.post<typeof coverage>("/api/auth/key-coverage-test", undefined, { timeoutMs: 30_000 }));
    } catch (e: unknown) {
      toast({ title: "Coverage test failed", description: errorMessage(e) || "Request failed", variant: "destructive" });
    } finally {
      setCoverageRunning(false);
    }
  };

  const apiKeys = {
    gemini: geminiKey, gemini_free_tier: geminiFreeTier, gemini_grounding: geminiGroundingKey,
    youtube: youtubeKey, x_bearer: xBearerKey, openrouter: openRouterKey, xai: xaiKey,
    brightdata: brightDataKey, brightdata_zone: brightDataKey ? brightDataZone.trim() || "web_unlocker1" : "",
    firecrawl: firecrawlKey,
  };
  return <PreferenceForm draft={{ api_keys: apiKeys }}>
    <SettingsLink panel="connections" sub="provider-keys" hash="#newsletter">Newsletter provider key</SettingsLink>
    <div className="rounded-xl border border-border p-3.5">
      <div className="flex items-center justify-between mb-2">
        <span className="text-sm font-medium text-foreground">Key coverage</span>
        <button onClick={runCoverageTest} disabled={coverageRunning}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-secondary text-xs font-medium hover:bg-surface-hover transition-colors disabled:opacity-50">
          {coverageRunning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
          {coverageRunning ? "Testing…" : coverage ? "Re-run test" : "Run test"}
        </button>
      </div>
      <div className="space-y-1.5">
        {([["Text-AI", coverage?.text], ["Web search", coverage?.search], ["YouTube", coverage?.youtube], ["Podcast AI", coverage?.podcast], ["X API", coverage?.x]] as const).map(([label, r]) => (
          <div key={label} className="flex items-start gap-2 text-xs">
            <span className={`mt-1 w-2 h-2 rounded-full flex-shrink-0 ${!r ? "bg-muted-foreground/25" : r.status === "ok" ? "bg-green-600" : r.status === "warning" ? "bg-amber-500" : "bg-red-500"}`} />
            <div className="min-w-0">
              <span className="text-foreground">{label}</span>
              {r && <span className={r.status === "warning" ? "text-amber-600 dark:text-amber-400" : r.status === "error" ? "text-red-500" : "text-muted-foreground"}> — {r.detail || `Primary OK (${r.model}, ${(r.ms / 1000).toFixed(1)}s)`}</span>}
            </div>
          </div>
        ))}
      </div>
      {!!coverage?.routing?.length && (
        <div className="mt-3 pt-3 border-t border-border">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">Current routing from saved settings</p>
          <div className="space-y-2.5">
            {coverage.routing.map((route) => (
              <div key={route.label} className="rounded-lg bg-secondary/60 px-3 py-2">
                <p className="text-xs font-medium text-foreground mb-1">{route.label}</p>
                {route.unavailable ? (
                  <p className="text-[11px] text-red-500">Unavailable — {route.unavailable}</p>
                ) : (
                  <div className="space-y-1">
                    {route.steps.map((step, index) => (
                      <div key={`${step.when}:${step.key_id}:${step.model}`} className="grid grid-cols-[auto_1fr] gap-x-2 text-[11px] leading-4">
                        <span className={index === 0 ? "font-medium text-foreground" : "text-amber-600 dark:text-amber-400"}>{step.when}</span>
                        <span className="min-w-0 text-muted-foreground">
                          {usageKeyLabel(step.key_id, step.provider)} · {step.tier} · <span className="break-all">{step.model}</span>
                        </span>
                        {step.probe && (
                          <span className={`col-start-2 flex items-start gap-1.5 ${step.probe.status === "ok" ? "text-green-600" : "text-red-500"}`}>
                            <span className={`mt-1.5 h-1.5 w-1.5 flex-shrink-0 rounded-full ${step.probe.status === "ok" ? "bg-green-600" : "bg-red-500"}`} />
                            <span>
                              {step.probe.status === "ok"
                                ? `${index === 0 ? "Primary" : "Backup"} test OK (${(step.probe.ms / 1000).toFixed(1)}s)`
                                : `${index === 0 ? "Primary" : "Backup"} test failed — ${step.probe.detail || "Unknown error"}`}
                            </span>
                          </span>
                        )}
                      </div>
                    ))}
                    {route.steps.length === 1 && (
                      <p className="text-[10px] text-muted-foreground">
                        {route.steps[0].provider === "gemini"
                          ? "No quota/high-demand backup is configured for this route."
                          : "Selected provider only; Gemini fallbacks do not apply."}
                      </p>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      <p className="text-[11px] text-muted-foreground mt-2">Runs small live calls through every saved primary and configured Gemini/OpenRouter backup — save changes first. Green means the primary and its configured backups are healthy; amber means work can continue but a primary or backup failed; red means no configured route worked. Each row below shows its own test result. Usage records which AI key handled each call. Podcast STT is validated without transcribing audio. The X check makes one News search and one account lookup with your X key; those requests count against your X project. Identical AI probes are reused; each distinct OpenRouter search probe may cost roughly $0.001.</p>
    </div>
    <div>
      <p className="text-xs text-muted-foreground mb-3">Saved keys are never sent back to your browser. Existing fields represent a saved key: leave unchanged to keep it, replace the entire field to rotate it, or clear it to remove it. Save Changes applies your edits.</p>
      <label className="text-sm font-medium text-foreground mb-1.5 block">Google Gemini API Key</label>
      <div className="relative">
        <input
          type={showKey ? "text" : "password"}
          value={geminiKey}
          onChange={(e) => setGeminiKey(e.target.value)}
          placeholder={geminiKey ? "AIza..." : "Enter your Gemini API key"}
          className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
          autoComplete="one-time-code"
          data-1p-ignore
          data-lpignore="true"
        />
        {geminiKey && (
          <button onClick={() => setShowKey(!showKey)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50 transition-colors">
            {showKey ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}
          </button>
        )}
      </div>
      <p className="text-xs text-muted-foreground mt-1.5">
        Used for direct Gemini text and native YouTube analysis. Create a key in{" "}
        <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-0.5">
          Google AI Studio <ExternalLink className="w-3 h-3" />
        </a>
      </p>
      {geminiKey && (
        <label className="flex items-start gap-2 mt-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={geminiFreeTier}
            onChange={(e) => setGeminiFreeTier(e.target.checked)}
            className="mt-0.5 accent-primary"
          />
          <span className="text-xs text-muted-foreground">
            <b>My main Gemini key uses the free tier.</b> It will be used for ordinary Gemini
            text and video, but never for Search Grounding or followed-story research. Configure quota and high-demand fallbacks in Models & advanced.
          </span>
        </label>
      )}
      <div className="mt-3">
        <label className="text-sm font-medium text-foreground mb-1.5 block">
          Paid Gemini Key <span className="text-xs font-normal text-muted-foreground">(search & followed stories)</span>
        </label>
        <input
          type="password"
          value={geminiGroundingKey}
          onChange={(e) => {
            setGeminiGroundingKey(e.target.value);

          }}
          placeholder="Separate billing-enabled key for Search Grounding"
          className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
          autoComplete="one-time-code"
          data-1p-ignore
          data-lpignore="true"
        />
        <p className="text-xs text-muted-foreground mt-1.5">
          Used directly for native Gemini web search and all followed-story research: planning,
          coverage review, reports and chart lookups. No free-key fallback. If omitted, those features
          require a billing-enabled main key marked non-free-tier, or an OpenRouter model.
          Other Gemini features stay on the main key unless you enable paid-key fallback in Models & advanced.
        </p>
      </div>
    </div>
    <div className="pt-2">
      <label className="text-sm font-medium text-foreground mb-1.5 block">OpenRouter API Key</label>
      <div className="relative">
        <input
          type={showOpenRouterKey ? "text" : "password"}
          value={openRouterKey}
          onChange={(e) => {
            setOpenRouterKey(e.target.value);

          }}
          placeholder="sk-or-… — required to use OpenRouter models"
          className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
          autoComplete="one-time-code"
          data-1p-ignore
          data-lpignore="true"
        />
        {openRouterKey && (
          <button onClick={() => setShowOpenRouterKey(!showOpenRouterKey)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50 transition-colors">
            {showOpenRouterKey ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}
          </button>
        )}
      </div>
      <p className="text-xs text-muted-foreground mt-1.5">
        Lets you choose any model (GPT, Claude, Grok, …) for recaps/features — type it as <code className="bg-secondary px-1 rounded">vendor/model</code> in any model dropdown. Get a key at{" "}
        <a href="https://openrouter.ai/keys" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-0.5">
          openrouter.ai/keys <ExternalLink className="w-3 h-3" />
        </a>
      </p>
    </div>
    <div id="firecrawl-key-settings" className="space-y-2 pt-3 border-t border-border scroll-mt-6">
      <div>
        <label className="text-sm font-medium text-foreground mb-1 block">Firecrawl</label>
        <p className="text-xs text-muted-foreground">Required for crawler feeds and any legacy RSS feed explicitly routed through Firecrawl. Every scrape uses your personal key; GoodBrief never uses a shared fallback. Scheduled work emails you if it cannot run because the key is missing.</p>
      </div>
      <div className="relative">
        <input
          type={showFirecrawlKey ? "text" : "password"}
          value={firecrawlKey}
          onChange={(e) => setFirecrawlKey(e.target.value)}
          placeholder="fc-...your Firecrawl API key"
          className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
          autoComplete="one-time-code"
          data-1p-ignore
          data-lpignore="true"
        />
        {firecrawlKey && (
          <button onClick={() => setShowFirecrawlKey(!showFirecrawlKey)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50 transition-colors">
            {showFirecrawlKey ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}
          </button>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">Create an API key in the <a href="https://www.firecrawl.dev/app/api-keys" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-0.5">Firecrawl dashboard <ExternalLink className="w-3 h-3" /></a>. Saving a key does not create or enable a crawler by itself.</p>
    </div>
    <div id="brightdata-key-settings" className="space-y-2 pt-3 border-t border-border scroll-mt-6">
      <div>
        <label className="text-sm font-medium text-foreground mb-1 block">Bright Data Web Unlocker</label>
        <p className="text-xs text-muted-foreground">Required only for feeds or crawlers where you enable Bright Data proxy fetching. Every request is billed to your key; GoodBrief never uses a shared fallback.</p>
      </div>
      <div className="relative">
        <input
          type={showBrightDataKey ? "text" : "password"}
          value={brightDataKey}
          onChange={(e) => setBrightDataKey(e.target.value)}
          placeholder="Your Bright Data API key"
          className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
          autoComplete="one-time-code"
          data-1p-ignore
          data-lpignore="true"
        />
        {brightDataKey && (
          <button onClick={() => setShowBrightDataKey(!showBrightDataKey)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50 transition-colors">
            {showBrightDataKey ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}
          </button>
        )}
      </div>
      {brightDataKey && (
        <div>
          <label className="text-[11px] font-medium text-muted-foreground block mb-1">Web Unlocker zone</label>
          <input
            type="text"
            value={brightDataZone}
            onChange={(e) => setBrightDataZone(e.target.value)}
            placeholder="web_unlocker1"
            className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
          />
        </div>
      )}
      <p className="text-[11px] text-muted-foreground">Create or copy an API token and zone in the <a href="https://brightdata.com/cp/zones" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-0.5">Bright Data control panel <ExternalLink className="w-3 h-3" /></a>. Saving a key does not enable proxying by itself.</p>
    </div>
    <div className="pt-2">
      <label className="text-sm font-medium text-foreground mb-1.5 block">YouTube Data API Key</label>
      <div className="relative">
        <input
          type={showYoutubeKey ? "text" : "password"}
          value={youtubeKey}
          onChange={(e) => setYoutubeKey(e.target.value)}
          placeholder={youtubeKey ? "AIza..." : "Using system default — enter your own to override"}
          className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
        />
        {youtubeKey && (
          <button onClick={() => setShowYoutubeKey(!showYoutubeKey)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50 transition-colors">
            {showYoutubeKey ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}
          </button>
        )}
      </div>
      <p className="text-xs text-muted-foreground mt-1.5">
        Override with your own key from{" "}
        <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-0.5">
          Google Cloud Console <ExternalLink className="w-3 h-3" />
        </a>
        {" "}— enable the YouTube Data API v3
      </p>
    </div>
    <div className="pt-2 border-t border-border space-y-3">
      <div className="flex items-center gap-2 pt-1">
        <svg className="w-4 h-4 text-foreground" viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.748l7.73-8.835L1.254 2.25H8.08l4.259 5.632zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg>
        <h3 className="text-sm font-semibold text-foreground">X Data API Bearer Token</h3>
      </div>
      <div className="relative">
        <input
          type={showXKey ? "text" : "password"}
          value={xBearerKey}
          onChange={(e) => setXBearerKey(e.target.value)}
          placeholder="AAAA...your Bearer Token"
          className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
        />
        {xBearerKey && (
          <button onClick={() => setShowXKey(!showXKey)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50 transition-colors">
            {showXKey ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}
          </button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Required for every X data request: News searches, account feeds, story-post loading, manual sync, and scheduled sync. GoodBrief never substitutes a shared X key. Get your bearer token from the{" "}
        <a href="https://developer.x.com/en/portal/dashboard" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-0.5">
          X Developer Portal <ExternalLink className="w-3 h-3" />
        </a>
        {" "}— your X project must have access to the endpoints you use and sufficient spend capacity. Stored privately in your profile and never exposed through MCP.
      </p>
    </div>
    <div><label className="text-[11px] font-medium text-muted-foreground block mb-1">xAI API key</label><div className="relative">
      <input type={showXaiKey ? "text" : "password"} value={xaiKey} onChange={(e) => setXaiKey(e.target.value)} placeholder="xai-… API key"
        className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary font-mono" autoComplete="one-time-code" data-1p-ignore />
      {xaiKey && <button onClick={() => setShowXaiKey(!showXaiKey)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50">{showXaiKey ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}</button>}
    </div></div>
    <SettingsLink panel="models" sub="fallbacks">Configure model fallbacks</SettingsLink> · <SettingsLink panel="models" sub="budgets">Review budgets and usage</SettingsLink>
  </PreferenceForm>;
}
