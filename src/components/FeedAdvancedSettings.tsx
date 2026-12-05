import { errorMessage } from "@/lib/errorMessage";
import { useEffect, useState } from "react";
import { ChevronDown, Loader2, Save } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { patchExtractionConfig } from "@/lib/api";
import { http } from "@/lib/http";
import type { Feed } from "@/types/rss";

interface Props {
  feed: Feed;
  onFeedsChanged: () => void;
}

// Per-feed advanced settings: surfaces every extraction_config key the system
// reads, grouped by purpose. Values are patched as a JSONB merge so unrelated
// keys (sync status, etc.) survive. See src/lib/feedCustomizations.ts for the
// canonical list of integration keys.

interface DraftState {
  content_selector: string;
  gallery_selector: string;
  remove_selectors: string; // comma-separated for UI
  remove_tags: string;      // comma-separated for UI
  rokka_pattern: string;
  rokka_append: string;
  il_pattern: string;
  il_append: string;
  fetch_via: "none" | "brightdata" | "firecrawl";
  fetch_article_images: boolean;
  image_fetch_via: "brightdata" | "direct";
  hydrate_content: boolean;
  highlights_count: number;
  min_hours_between_syncs: number;
}

function readDraft(cfg: Feed["extractionConfig"]): DraftState {
  const ip = cfg.image_providers || {};
  const legacyFirecrawl = cfg.fetch_via_firecrawl === true && !cfg.fetch_via;
  return {
    content_selector: typeof cfg.content_selector === "string" ? cfg.content_selector : "",
    gallery_selector: typeof cfg.gallery_selector === "string" ? cfg.gallery_selector : "",
    remove_selectors: Array.isArray(cfg.remove_selectors) ? cfg.remove_selectors.join(", ") : "",
    remove_tags: Array.isArray(cfg.remove_tags) ? cfg.remove_tags.join(", ") : "",
    rokka_pattern: ip.rokka?.pattern || "",
    rokka_append: ip.rokka?.append || "",
    il_pattern: ip.il?.pattern || "",
    il_append: ip.il?.append || "",
    fetch_via: legacyFirecrawl
      ? "firecrawl"
      : cfg.fetch_via === "brightdata" || cfg.fetch_via === "firecrawl"
        ? cfg.fetch_via
        : "none",
    fetch_article_images: !!cfg.fetch_article_images,
    image_fetch_via: cfg.image_fetch_via === "direct" ? "direct" : "brightdata",
    hydrate_content: cfg.hydrate_content !== false,
    highlights_count: Number(cfg.highlights_count) || 5,
    min_hours_between_syncs: Number(cfg.min_hours_between_syncs) || 0,
  };
}

function draftToPatch(d: DraftState): Record<string, unknown> {
  const splitCsv = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
  const remove_selectors = splitCsv(d.remove_selectors);
  const remove_tags = splitCsv(d.remove_tags);

  const image_providers: Feed["extractionConfig"]["image_providers"] = {};
  if (d.rokka_pattern || d.rokka_append) {
    image_providers.rokka = {};
    if (d.rokka_pattern) image_providers.rokka.pattern = d.rokka_pattern;
    if (d.rokka_append) image_providers.rokka.append = d.rokka_append;
  }
  if (d.il_pattern || d.il_append) {
    image_providers.il = {};
    if (d.il_pattern) image_providers.il.pattern = d.il_pattern;
    if (d.il_append) image_providers.il.append = d.il_append;
  }

  return {
    content_selector: d.content_selector || null,
    gallery_selector: d.gallery_selector || null,
    remove_selectors: remove_selectors.length ? remove_selectors : null,
    remove_tags: remove_tags.length ? remove_tags : null,
    image_providers: Object.keys(image_providers).length ? image_providers : null,
    fetch_via: d.fetch_via === "none" ? null : d.fetch_via,
    fetch_via_firecrawl: null, // always drop the legacy boolean once user touches advanced
    fetch_article_images: d.fetch_article_images || null,
    image_fetch_via: d.fetch_article_images ? d.image_fetch_via : null,
    hydrate_content: d.hydrate_content,
    hydration_policy_auto: false,
    hydration_policy_mode: null,
    hydration_policy_reason: null,
    highlights_count: d.fetch_article_images ? d.highlights_count : null,
    min_hours_between_syncs: d.min_hours_between_syncs > 0 ? d.min_hours_between_syncs : null,
  };
}

function FieldLabel({ label, hint }: { label: string; hint?: string }) {
  return (
    <div>
      <div className="text-[11px] font-medium text-foreground">{label}</div>
      {hint && <div className="text-[10px] text-muted-foreground leading-snug">{hint}</div>}
    </div>
  );
}

export default function FeedAdvancedSettings({ feed, onFeedsChanged }: Props) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DraftState>(() => readDraft(feed.extractionConfig || {}));
  const [saving, setSaving] = useState(false);
  const [providerKeys, setProviderKeys] = useState<{ brightdata: boolean; firecrawl: boolean } | null>(null);
  const feedConfig = feed.extractionConfig || {};
  const automaticHydrationReason = feedConfig.hydration_policy_auto === true && typeof feedConfig.hydration_policy_reason === "string"
    ? feedConfig.hydration_policy_reason
    : null;

  useEffect(() => {
    if (!open) return;
    http.get<{ api_keys?: Record<string, unknown> }>("/api/auth/api-keys")
      .then((data) => setProviderKeys({
        brightdata: typeof data.api_keys?.brightdata === "string" && !!String(data.api_keys.brightdata).trim(),
        firecrawl: typeof data.api_keys?.firecrawl === "string" && !!String(data.api_keys.firecrawl).trim(),
      }))
      .catch(() => setProviderKeys({ brightdata: false, firecrawl: false }));
  }, [open]);

  if (feed.feedSubtype === "srf_bilder_der_woche") {
    return (
      <details className="border-t border-border/50 pt-1.5 mt-1.5">
        <summary className="cursor-pointer list-none flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground select-none">
          <ChevronDown className="w-3 h-3 -rotate-90 group-open:rotate-0" />
          Source preset
        </summary>
        <div className="mt-2 ml-4 rounded-lg border border-border/60 bg-secondary/30 px-3 py-2 text-[10px] leading-relaxed text-muted-foreground">
          <span className="font-medium text-foreground">SRF Bilder der Woche is managed automatically.</span>{" "}
          Only matching weekly editions are ingested; their complete captioned Rokka galleries are fetched directly and routed to the dedicated recap section. No proxy or AI extraction is used.
        </div>
      </details>
    );
  }

  const save = async () => {
    const needsBrightData = draft.fetch_via === "brightdata"
      || (draft.fetch_article_images && draft.image_fetch_via === "brightdata");
    const needsFirecrawl = draft.fetch_via === "firecrawl";
    if ((needsBrightData && providerKeys?.brightdata !== true) || (needsFirecrawl && providerKeys?.firecrawl !== true)) {
      const provider = needsFirecrawl ? "Firecrawl" : "Bright Data";
      toast({ title: `${provider} key required`, description: "Add your personal key in Settings → Connections → Provider keys before enabling this route.", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      await patchExtractionConfig(feed.id, draftToPatch(draft));
      toast({ title: "Advanced settings saved" });
      onFeedsChanged();
    } catch (err: unknown) {
      toast({ title: "Save failed", description: errorMessage(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <details
      open={open}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
      className="border-t border-border/50 pt-1.5 mt-1.5"
    >
      <summary className="cursor-pointer list-none flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground select-none">
        <ChevronDown className={`w-3 h-3 transition-transform ${open ? "" : "-rotate-90"}`} />
        Advanced
      </summary>

      <div className="space-y-3 mt-2 pl-4 pr-1">
        {/* Content extraction */}
        <div className="space-y-2">
          <div className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground/70">Content extraction</div>
          <div className="grid grid-cols-[140px_1fr] gap-2 items-center">
            <FieldLabel label="Fetch full article text" hint="Chosen automatically when a feed is added: page fetching for excerpt feeds, or the feed body when it is already complete or page extraction is unsuitable. No AI or paid proxy." />
            <div>
              <Switch
                checked={draft.hydrate_content}
                onCheckedChange={(v) => setDraft({ ...draft, hydrate_content: v })}
                className="h-4 w-7"
              />
              {automaticHydrationReason && (
                <p className="mt-1 text-[9px] leading-snug text-muted-foreground">Auto: {automaticHydrationReason}</p>
              )}
            </div>
            <FieldLabel label="Content selector" hint="CSS selector for the article body. Defaults to <article>/<main>/.content/<body>." />
            <Input value={draft.content_selector} onChange={(e) => setDraft({ ...draft, content_selector: e.target.value })} className="h-7 text-xs font-mono" placeholder=".a-b" />
            <FieldLabel label="Gallery selector" hint="CSS selector for in-page gallery images (used when fetch_article_images is on)." />
            <Input value={draft.gallery_selector} onChange={(e) => setDraft({ ...draft, gallery_selector: e.target.value })} className="h-7 text-xs font-mono" placeholder="img.pvI" />
            <FieldLabel label="Strip selectors" hint="Comma-separated. Removed before extraction." />
            <Input value={draft.remove_selectors} onChange={(e) => setDraft({ ...draft, remove_selectors: e.target.value })} className="h-7 text-xs" placeholder=".ads, .related" />
            <FieldLabel label="Strip tags" hint="Comma-separated HTML tag names." />
            <Input value={draft.remove_tags} onChange={(e) => setDraft({ ...draft, remove_tags: e.target.value })} className="h-7 text-xs" placeholder="aside, iframe" />
          </div>
        </div>

        {/* Image-URL rewriters */}
        <div className="space-y-2">
          <div className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground/70">Image URL rewriters</div>
          <div className="grid grid-cols-[140px_1fr] gap-2 items-center">
            <FieldLabel label="Rokka pattern" hint="e.g. /static/cms/images/1280w/o-dpr-1/{id}.webp" />
            <Input value={draft.rokka_pattern} onChange={(e) => setDraft({ ...draft, rokka_pattern: e.target.value })} className="h-7 text-xs font-mono" />
            <FieldLabel label="Rokka append" hint="Query suffix appended to rewritten URLs." />
            <Input value={draft.rokka_append} onChange={(e) => setDraft({ ...draft, rokka_append: e.target.value })} className="h-7 text-xs font-mono" />
            <FieldLabel label="IL pattern" />
            <Input value={draft.il_pattern} onChange={(e) => setDraft({ ...draft, il_pattern: e.target.value })} className="h-7 text-xs font-mono" />
            <FieldLabel label="IL append" hint="e.g. &width=1280" />
            <Input value={draft.il_append} onChange={(e) => setDraft({ ...draft, il_append: e.target.value })} className="h-7 text-xs font-mono" />
          </div>
        </div>

        {/* Proxy fetch */}
        <div className="space-y-2">
          <div className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground/70">Proxy fetch</div>
          <div className="grid grid-cols-[140px_1fr] gap-2 items-center">
            <FieldLabel label="Proxy fetcher" hint="Bright Data and Firecrawl each require your personal key in Settings → Connections → Provider keys. No shared provider key is used." />
            <select
              value={draft.fetch_via}
              onChange={(e) => setDraft({ ...draft, fetch_via: e.target.value as DraftState["fetch_via"] })}
              className="h-7 rounded border border-input bg-background px-2 text-xs"
            >
              <option value="none">None (direct fetch)</option>
              <option value="brightdata" disabled={providerKeys?.brightdata === false}>Bright Data (your key)</option>
              <option value="firecrawl" disabled={providerKeys?.firecrawl === false}>Firecrawl (your key; legacy RSS route)</option>
            </select>

            <FieldLabel label="Fetch article page" hint="When on, fetches each article URL and embeds a 5-image gallery + body." />
            <Switch
              checked={draft.fetch_article_images}
              onCheckedChange={(v) => setDraft({ ...draft, fetch_article_images: v })}
              className="h-4 w-7"
            />

            <FieldLabel label="Article/image route" hint="Direct is free. Bright Data is only for blocked article pages and images, and uses your personal key." />
            <select
              value={draft.image_fetch_via}
              onChange={(e) => setDraft({ ...draft, image_fetch_via: e.target.value as DraftState["image_fetch_via"] })}
              disabled={!draft.fetch_article_images}
              className="h-7 rounded border border-input bg-background px-2 text-xs disabled:opacity-50"
            >
              <option value="direct">Direct (no proxy cost)</option>
              <option value="brightdata">Bright Data (personal key)</option>
            </select>

            <FieldLabel label="Highlights count" hint="Curated images per article (default 5)." />
            <Input
              type="number" min={1} max={30}
              value={draft.highlights_count}
              onChange={(e) => setDraft({ ...draft, highlights_count: Number(e.target.value) || 5 })}
              className="h-7 text-xs w-20"
            />

            <FieldLabel label="Throttle (hours)" hint="Skip sync if last success was within N hours. 0 = no throttle." />
            <Input
              type="number" min={0} max={168}
              value={draft.min_hours_between_syncs}
              onChange={(e) => setDraft({ ...draft, min_hours_between_syncs: Number(e.target.value) || 0 })}
              className="h-7 text-xs w-20"
            />
          </div>
        </div>

        <div className="flex justify-end pt-1">
          <button
            onClick={save}
            disabled={saving}
            className="inline-flex items-center gap-1 px-3 py-1 text-xs rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
            Save advanced
          </button>
        </div>
      </div>
    </details>
  );
}
