import SettingsLink from "./settings/SettingsLink";
import { Modal } from "@/components/ui/modal";
import SettingsSectionBody from "./settings/SettingsSectionBody";
import SettingsSectionHeader from "./settings/SettingsSectionHeader";
import { useSettingsSurface } from "./settings/SettingsSurface";
import { useState, useEffect } from "react";
import { Copy, EyeOff, Eye, Save, Check } from "lucide-react";
import { fetchUserPreferences, saveUserPreferences, type NewsletterConfig } from "@/lib/preferencesApi";
import { useToast } from "@/hooks/use-toast";

const DEFAULT_NEWSLETTER_DOMAIN = import.meta.env.VITE_DEFAULT_NEWSLETTER_DOMAIN || "mail.goodbrief.co";

interface Props {
  credential?: boolean;
  open: boolean;
  onClose: () => void;
  onBack?: () => void;
}

export default function NewsletterSettings({ open, onClose, onBack, credential = false }: Props) {
  const surface = useSettingsSurface();
  const { toast } = useToast();
  const [config, setConfig] = useState<NewsletterConfig>({});
  const [showResendKey, setShowResendKey] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    fetchUserPreferences()
      .then((p) => setConfig(p.newsletter_config || {}))
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, [open]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveUserPreferences({ newsletter_config: credential ? { resend_api_key: config.resend_api_key } : { inbound_email_domain: config.inbound_email_domain || "" } });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      toast({ title: "Saved", description: "Newsletter settings updated." });
    } catch (err) {
      toast({ title: "Save failed", description: String(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <Modal label="Newsletter setup" onClose={onClose} enabled={!surface.embedded}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[85vh] flex flex-col safe-bottom shadow-xl")}>
        {/* Header */}
        <SettingsSectionHeader title="Newsletter setup" onBack={onBack} onClose={onClose} />

        {/* Content */}
        <SettingsSectionBody className="space-y-4">
          {loadFailed && <p role="alert">Could not load newsletter settings. Reopen this page to retry.</p>}
          {loading ? (
            <div className="flex items-center justify-center py-8">
              <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                By default, newsletter emails are delivered via <strong>{DEFAULT_NEWSLETTER_DOMAIN}</strong>. You can override this with your own Resend domain and provider key.
              </p>

              <SettingsLink panel={credential ? "sources" : "connections"} sub={credential ? "newsletter-inbox" : "provider-keys"} hash={credential ? "" : "#newsletter"}>{credential ? "Newsletter inbox" : "Newsletter provider key"}</SettingsLink>
              {/* Setup guide */}
              <details className="border-b border-border pb-4 space-y-3">
                <summary className="cursor-pointer text-sm font-medium">Set up a custom newsletter domain</summary>
                <ol className="text-xs text-muted-foreground space-y-2 list-decimal list-inside">
                  <li>
                    Create a{" "}
                    <a href="https://resend.com" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Resend</a>{" "}
                    account if you don't have one
                  </li>
                  <li>
                    Add your inbound domain in{" "}
                    <a href="https://resend.com/domains" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Resend → Domains</a>{" "}
                    and verify DNS records (MX + SPF)
                  </li>
                  <li>
                    Create an API key in{" "}
                    <a href="https://resend.com/api-keys" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Resend → API Keys</a>
                  </li>
                  <li>Save the domain in Newsletter inbox and the key in Newsletter provider</li>
                  <li>
                    Set up a webhook in{" "}
                    <a href="https://resend.com/webhooks" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Resend → Webhooks</a>:
                  </li>
                </ol>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Webhook URL</label>
                  <div className="flex items-center gap-2 p-2.5 rounded-lg bg-secondary">
                    <code className="flex-1 text-xs text-foreground break-all select-all font-mono">
                      {`${import.meta.env.VITE_API_URL || ""}/api/content/newsletter`}
                    </code>
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(`${import.meta.env.VITE_API_URL || ""}/api/content/newsletter`);
                        toast({ title: "Copied!", description: "Webhook URL copied to clipboard." });
                      }}
                      className="flex-shrink-0 p-1.5 rounded hover:bg-background/50 transition-colors"
                      title="Copy URL"
                    >
                      <Copy className="w-3.5 h-3.5 text-muted-foreground" />
                    </button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    In Resend Webhooks, subscribe to the <strong>email.received</strong> event and paste this URL.
                  </p>
                </div>
              </details>

              {credential ? <>
              <div>
                <label className="text-sm font-medium text-foreground mb-1.5 block">Resend API Key</label>
                <div className="relative">
                  <input
                    type={showResendKey ? "text" : "password"}
                    value={config.resend_api_key || ""}
                    onChange={(e) => setConfig({ ...config, resend_api_key: e.target.value })}
                    placeholder="Enter a replacement key, or leave empty to clear"
                    autoComplete="off"
                    name="resend-api-key"
                    className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 pr-10 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
                  />
                  {config.resend_api_key && (
                    <button
                      onClick={() => setShowResendKey(!showResendKey)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-background/50 transition-colors"
                    >
                      {showResendKey ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}
                    </button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground mt-2">Saved keys are not displayed. Leave the saved-key placeholder unchanged to keep it, replace it to rotate, or clear it and save to remove.</p>
              </div>

              </> : <>
              <div>
                <label className="text-sm font-medium text-foreground mb-1.5 block">Inbound Email Domain</label>
                <input
                  type="text"
                  value={config.inbound_email_domain || ""}
                  onChange={(e) => setConfig({ ...config, inbound_email_domain: e.target.value || undefined })}
                  placeholder="e.g. news.yourdomain.com"
                  className="w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary font-mono"
                />
                <p className="text-xs text-muted-foreground mt-1.5">
                  Must match the domain verified in Resend.
                </p>
              </div>
              </>}
            </>
          )}
        </SettingsSectionBody>

        {/* Footer */}
        <div className="px-4 py-3 sm:px-6 border-t border-border flex-shrink-0 flex justify-end">
          <button
            onClick={handleSave}
            disabled={saving || loading || loadFailed}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
          >
            {saved ? <Check className="w-4 h-4" /> : <Save className="w-4 h-4" />}
            {saved ? "Saved!" : saving ? "Saving…" : "Save Changes"}
          </button>
        </div>
      </div>
    </div></Modal>
  );
}
