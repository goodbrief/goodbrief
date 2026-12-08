import { errorMessage } from "@/lib/errorMessage";
import { newsletterSuffix } from "@/adapters/registry";
import { Modal } from "@/components/ui/modal";
import { useEffect, useState } from "react";
import { Bot, Check, Loader2, ShieldCheck, X } from "lucide-react";
import { answerMcpAuthorization, fetchMcpAuthorization, type McpAuthorizationRequest } from "@/lib/mcpApi";
import type { McpWritePermission } from "@/lib/mcpApi";
import McpPermissionControls from "./McpPermissionControls";
import McpSettingsReadControl from "./McpSettingsReadControl";

const SCOPE_LABELS: Record<string, string> = {
  "articles:read": `Read your articles, notes, chats, archived newsletters, PDF analyses${newsletterSuffix} and source snapshots`,
  "recaps:read": "Search and read your recaps",
  "stories:read": "Read your tracked stories, conversations, summary history, metrics and structured entries",
  "transcripts:read": "Read stored podcast transcripts, speaker turns and timestamps",
  "settings:read": "Read your non-secret settings, notifications, prompt history and AI usage (never API keys)",
};

export default function McpAuthorizationDialog({ requestId }: { requestId: string }) {
  return <AuthorizationForm key={requestId} requestId={requestId} />;
}

function AuthorizationForm({ requestId }: { requestId: string }) {
  const [request, setRequest] = useState<McpAuthorizationRequest | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [permissions,setPermissions]=useState<McpWritePermission[]>([]);
  const [settingsRead, setSettingsRead] = useState(false);

  useEffect(() => {
    let active=true;
    fetchMcpAuthorization(requestId).then(value=>{if(active)setRequest(value);}).catch((err) => {if(active)setError(err?.message || "This connection request is invalid or expired.");});
    return ()=>{active=false;};
  }, [requestId]);

  const answer = async (approved: boolean) => {
    setBusy(true);
    setError("");
    try {
      const result = await answerMcpAuthorization(requestId, approved, approved?permissions:[], request?.available_settings_read ? approved && settingsRead : undefined);
      window.location.assign(result.redirect_url);
    } catch (err: unknown) {
      setError(errorMessage(err) || "Could not complete the connection.");
      setBusy(false);
    }
  };

  const returnToApp = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete("mcp_authorize");
    window.location.assign(url.toString());
  };

  return (
    <Modal label="Connect to GoodBrief" onClose={() => { if (request) void answer(false); else returnToApp(); }} closeDisabled={busy}><div className="fixed inset-0 z-[100] bg-foreground/50 backdrop-blur-sm flex items-end sm:items-center justify-center">
      <div aria-labelledby="mcp-consent-title" className="bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-xl max-h-[92dvh] flex flex-col shadow-2xl safe-bottom overflow-hidden">
        <div className="px-6 pt-5 pb-4 border-b border-border flex-shrink-0">
          <div className="w-11 h-11 rounded-xl bg-primary text-primary-foreground flex items-center justify-center mb-4">
            <Bot className="w-5 h-5" />
          </div>
          <h1 id="mcp-consent-title" className="font-serif text-xl font-semibold">Connect to GoodBrief?</h1>
          <p className="text-sm text-muted-foreground mt-1.5">
            {request ? <><strong className="text-foreground">{request.client_name}</strong> wants access to your GoodBrief library. Choose what it may do before connecting.</> : "Loading the connection request…"}
          </p>
          {request && <p className="text-[11px] text-muted-foreground mt-1">Client-provided name</p>}
        </div>

        <div className="p-6 space-y-5 min-h-0 overflow-y-auto">
          {error && <div role="alert" className="rounded-xl bg-destructive/10 text-destructive px-4 py-3 text-sm">{error}</div>}
          {!request ? (!error &&
            <div className="flex items-center justify-center py-8"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
          ) : (
            <>
              <div>
                <p className="text-sm font-semibold mb-2.5">Requested read access</p>
                <div className="space-y-2.5">
                  {request.scopes.filter(scope => !request.available_settings_read || scope !== "settings:read").map((scope) => (
                    <div key={scope} className="flex items-start gap-2.5 text-sm">
                      <Check className="w-4 h-4 text-emerald-600 mt-0.5 flex-shrink-0" />
                      <span>{SCOPE_LABELS[scope] || scope}</span>
                    </div>
                  ))}
                </div>
                {request.available_settings_read && <McpSettingsReadControl checked={settingsRead} disabled={busy} onChange={setSettingsRead} clientName={request.client_name} />}
              </div>
              <div className="border-t border-border pt-5">
                <h2 className="text-sm font-semibold">Editing rights</h2>
                <p className="text-xs text-muted-foreground mt-1 mb-4">Off by default. Your selections apply to the first connection and its initial tool list. Choose now if your client caches tools.</p>
                <McpPermissionControls clientName={request.client_name} available={request.available_write_permissions || []} permissions={permissions} disabled={busy}
                  onChange={(permission,enabled)=>setPermissions(current=>enabled?[...new Set([...current,permission])]:current.filter(item=>item!==permission))} />
              </div>
              <div className="flex gap-2.5 rounded-xl bg-secondary/60 px-4 py-3 text-xs text-muted-foreground leading-relaxed">
                <ShieldCheck className="w-4 h-4 text-primary flex-shrink-0 mt-0.5" />
                <span>{permissions.length ? "Only the editing categories you enable are granted. " : "With editing rights off, this connection is read-only. "}Connected agents may read untrusted third-party content from your library; grant only the permissions this client needs. GoodBrief never shares your API keys or admin controls. You can change permissions or revoke access in Settings → Connections → AI assistants. Removing a permission takes effect immediately; adding tools later may require reconnecting the client.</span>
              </div>
            </>
          )}
        </div>

        <div className="px-6 py-4 border-t border-border flex gap-3 flex-shrink-0">
          <button disabled={busy} onClick={() => request ? answer(false) : returnToApp()} className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-secondary text-sm font-medium hover:bg-surface-hover disabled:opacity-50">
            <X className="w-4 h-4" /> {request ? "Deny" : "Return to GoodBrief"}
          </button>
          <button disabled={busy || !request} onClick={() => answer(true)} className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Allow selected access
          </button>
        </div>
      </div>
    </div></Modal>
  );
}
