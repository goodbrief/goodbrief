import { Modal } from "@/components/ui/modal";
import SettingsSectionBody from "./settings/SettingsSectionBody";
import SettingsSectionHeader from "./settings/SettingsSectionHeader";
import { useSettingsSurface } from "./settings/SettingsSurface";
import { useEffect, useState } from "react";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { ExternalLink, ShieldAlert, CheckCircle2, Network } from "lucide-react";
import { INTEGRATIONS, DEEP_HANDLERS, feedUsesIntegration, type IntegrationDef } from "@/lib/feedCustomizations";
import { fetchFeedAdapters, type FeedAdapterDescriptor } from "@/lib/feedAdapters";
import type { Feed } from "@/types/rss";
import SettingsBackButton from './SettingsBackButton';

interface Props {
  open: boolean;
  onClose: () => void;
  onBack?: () => void;
  feeds: Feed[];
}

// Surfaces the per-feed customization registry (src/lib/feedCustomizations.ts)
// as a manage UI. One card per Integration — name, status, the feeds currently
// opted in, and the extraction_config keys that toggle it. Below them, a
// reference list of Deep Handlers for completeness.

function feedsUsing(feeds: Feed[], integration: IntegrationDef): Feed[] {
  return feeds.filter((f) => feedUsesIntegration(f.extractionConfig, integration.id));
}

function StatusBadge({ ok }: { ok: boolean }) {
  return ok ? (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
      <CheckCircle2 className="w-3 h-3" /> Configured
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
      <ShieldAlert className="w-3 h-3" /> Not in use
    </span>
  );
}

function IntegrationCard({ integration, feeds }: { integration: IntegrationDef; feeds: Feed[] }) {
  const using = feedsUsing(feeds, integration);
  const inUse = using.length > 0;
  return (
    <div className="border-b border-border py-4 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold leading-tight">{integration.name}</h3>
          <p className="text-[11px] text-muted-foreground mt-0.5">{integration.shortDescription}</p>
        </div>
        <StatusBadge ok={inUse} />
      </div>
      <p className="text-[11px] text-muted-foreground leading-relaxed">{integration.details}</p>

      <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
        {integration.costPerCall && (
          <div>
            <span className="text-muted-foreground/70">Cost</span>
            <div className="font-medium text-foreground">{integration.costPerCall}</div>
          </div>
        )}
        {integration.apiKeySecret && (
          <div>
            <span className="text-muted-foreground/70">Secret</span>
            <div className="font-mono text-[10px]">{integration.apiKeySecret}</div>
          </div>
        )}
        {integration.credentialRequirement && (
          <div>
            <span className="text-muted-foreground/70">Credential</span>
            <div className="font-medium text-foreground">{integration.credentialRequirement}</div>
          </div>
        )}
        <div>
          <span className="text-muted-foreground/70">Binary support</span>
          <div className="font-medium text-foreground">{integration.supportsBinary ? "Yes" : "No"}</div>
        </div>
        <div>
          <span className="text-muted-foreground/70">In use by</span>
          <div className="font-medium text-foreground">{using.length} feed{using.length === 1 ? "" : "s"}</div>
        </div>
      </div>

      {using.length > 0 && (
        <div className="pt-1.5 border-t border-border/60">
          <div className="text-[10px] uppercase tracking-wide text-muted-foreground/70 mb-1">Feeds using this</div>
          <ul className="space-y-0.5">
            {using.map((f) => (
              <li key={f.id} className="text-[11px] text-foreground truncate">
                <span className="mr-1">{f.icon || "•"}</span>{f.title}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="pt-1.5 border-t border-border/60">
        <div className="text-[10px] uppercase tracking-wide text-muted-foreground/70 mb-1">extraction_config keys</div>
        <div className="flex flex-wrap gap-1">
          {integration.feedKeys.map((k) => (
            <code key={k} className="text-[10px] bg-secondary/60 px-1.5 py-0.5 rounded text-foreground/80">{k}</code>
          ))}
        </div>
      </div>

      <div className="pt-1 text-[10px] text-muted-foreground/70 font-mono truncate" title={integration.codePath}>
        {integration.codePath}
      </div>
    </div>
  );
}

export default function IntegrationsSettings({ open, onClose, onBack, feeds }: Props) {
  const surface = useSettingsSurface();
  const [adapters, setAdapters] = useState<FeedAdapterDescriptor[]>([]);
  useEscapeKey(onClose, open && surface.embedded);
  useEffect(() => {
    if (open) void fetchFeedAdapters().then(setAdapters).catch(() => setAdapters([]));
  }, [open]);
  if (!open) return null;

  const proxyFetchers = INTEGRATIONS.filter((i) => i.category === "proxy_fetcher");
  const imageProviders = INTEGRATIONS.filter((i) => i.category === "image_provider");

  return (
    <Modal label="Integrations" onClose={onClose} enabled={!surface.embedded}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col safe-bottom")}>
        <SettingsSectionHeader title="Integrations" onBack={onBack} onClose={onClose} />

        <SettingsSectionBody className="space-y-5">
          <p className="text-sm"><a href="?panel=sources&sub=manage" className="text-primary underline">Manage sources</a> · <a href="?panel=connections&sub=provider-keys" className="text-primary underline">Provider keys</a></p>
          <div className="space-y-3">
            <div>
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground"><Network className="h-3.5 w-3.5" /> Source adapters</h3>
              <p className="mt-0.5 text-[11px] text-muted-foreground/80">Live routing catalog from the backend. Every automatic and manual sync resolves through this same registry.</p>
            </div>
            <div className="divide-y divide-border">
              {adapters.map((adapter) => {
                const count = feeds.filter((feed) => feed.feedType === adapter.feedType
                  && (!adapter.feedSubtype || feed.feedSubtype === adapter.feedSubtype)
                  && !(adapter.excludesFeedSubtypes || []).includes(feed.feedSubtype || "")).length;
                return <div key={adapter.id} className="py-3"><div className="flex items-start justify-between gap-2"><div><p className="text-sm font-semibold">{adapter.label}</p><p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{adapter.description}</p></div><span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] font-medium">{count}</span></div><p className="mt-2 font-mono text-[10px] text-muted-foreground/70">{adapter.id}</p></div>;
              })}
            </div>
          </div>
          <div className="space-y-3">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Proxy fetchers</h3>
              <p className="text-[11px] text-muted-foreground/80 mt-0.5">
                Residential or service-routed fetchers used by feeds whose source blocks direct egress from Google Cloud.
              </p>
            </div>
            {proxyFetchers.map((i) => (
              <IntegrationCard key={i.id} integration={i} feeds={feeds} />
            ))}
          </div>

          <div className="space-y-3">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Image-URL rewriters</h3>
              <p className="text-[11px] text-muted-foreground/80 mt-0.5">
                Per-feed transformations applied when extracting article HTML — typically to fetch larger image variants from a CMS's CDN.
              </p>
            </div>
            {imageProviders.map((i) => (
              <IntegrationCard key={i.id} integration={i} feeds={feeds} />
            ))}
          </div>

          {DEEP_HANDLERS.length > 0 && <div className="space-y-3">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Deep handlers</h3>
              <p className="text-[11px] text-muted-foreground/80 mt-0.5">
                Source-specific code paths with custom data models or rendering. Configure these in the matching source settings.
              </p>
            </div>
            {DEEP_HANDLERS.map((h) => (
              <div key={h.id} className="border-b border-border py-3">
                <h4 className="text-sm font-semibold">{h.name}</h4>
                <p className="text-[11px] text-muted-foreground/70 mt-0.5">{h.appliesTo}</p>
                <p className="text-[11px] text-muted-foreground mt-1.5 leading-relaxed">{h.description}</p>
                <div className="pt-2 text-[10px] text-muted-foreground/60 font-mono truncate" title={h.codePath}>
                  {h.codePath}
                </div>
              </div>
            ))}
          </div>}

          <div className="text-[10px] text-muted-foreground/60 text-center pt-2">
            Source adapters are registered once in the backend. This client catalog is only for optional integrations and post-ingestion transformations.
            {import.meta.env.VITE_SOURCE_GUIDE_URL && <a href={import.meta.env.VITE_SOURCE_GUIDE_URL} target="_blank" rel="noopener" className="ml-1 inline-flex items-center gap-1 text-primary/80 hover:text-primary">
              AGENTS.md <ExternalLink className="w-2.5 h-2.5" />
            </a>}
          </div>
        </SettingsSectionBody>
      </div>
    </div></Modal>
  );
}
