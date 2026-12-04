import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { errorMessage } from "@/lib/errorMessage";
import { newsletterSuffix } from "@/adapters/registry";
import { Modal } from "@/components/ui/modal";
import SettingsSectionBody from "./settings/SettingsSectionBody";
import SettingsSectionHeader from "./settings/SettingsSectionHeader";
import { useSettingsSurface } from "./settings/SettingsSurface";
import { useEffect, useState } from "react";
import { Bot, Copy, ExternalLink, Loader2, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { useToast } from "@/hooks/use-toast";
import { fetchMcpStatus, revokeMcpConnection, setMcpConnectionPermissions, setMcpEnabled, type McpStatus, type McpWritePermission } from "@/lib/mcpApi";
import { Switch } from "@/components/ui/switch";
import McpPermissionControls, { MCP_EDITING_RIGHTS } from "./McpPermissionControls";
import McpSettingsReadControl from "./McpSettingsReadControl";

interface Props { open: boolean; onClose: () => void; onBack?: () => void }

const SCOPE_NAMES: Record<string, string> = {
  "articles:read": "Articles",
  "recaps:read": "Recaps",
  "stories:read": "Stories",
  "transcripts:read": "Transcripts",
  "settings:read": "Settings, notifications & usage",
};


export default function McpSettings({ open, onClose, onBack }: Props) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const surface = useSettingsSurface();
  const { toast } = useToast();
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  useEscapeKey(onClose, open && surface.embedded);

  const load = async () => {
    setLoading(true);
    try { setStatus(await fetchMcpStatus()); }
    catch (err: unknown) { toast({ title: "Could not load AI Connections", description: errorMessage(err), variant: "destructive" }); }
    finally { setLoading(false); }
  };
  useEffect(() => { if (open) void load(); }, [open]);

  const copy = async (value: string, label: string) => {
    await navigator.clipboard.writeText(value);
    toast({ title: `${label} copied` });
  };

  const toggle = async (enabled: boolean) => {
    if (!status) return;
    setBusy(true);
    try {
      await setMcpEnabled(enabled);
      setStatus({ ...status, enabled, connections: enabled ? status.connections : [] });
      toast({ title: enabled ? "AI connections enabled" : "AI connections disabled", description: enabled ? "New clients can now ask you to approve access." : "All existing access and refresh tokens were revoked." });
    } catch (err: unknown) {
      toast({ title: "Update failed", description: errorMessage(err), variant: "destructive" });
    } finally { setBusy(false); }
  };

  const revoke = async (id: string) => {
    if (!status) return;
    setBusy(true);
    try {
      await revokeMcpConnection(id);
      setStatus({ ...status, connections: status.connections.filter((connection) => connection.id !== id) });
      toast({ title: "Connection revoked" });
    } catch (err: unknown) {
      toast({ title: "Revoke failed", description: errorMessage(err), variant: "destructive" });
    } finally { setBusy(false); }
  };

  const setPermission = async (connectionId: string, permission: McpWritePermission, enabled: boolean) => {
    if (!status) return;
    const connection = status.connections.find((item) => item.id === connectionId);
    if (!connection) return;
    const current = connection.write_permissions || [];
    const permissions = enabled
      ? [...new Set([...current, permission])]
      : current.filter((item) => item !== permission);
    setBusy(true);
    try {
      const result = await setMcpConnectionPermissions(connectionId, permissions);
      setStatus({
        ...status,
        connections: status.connections.map((item) => item.id === connectionId
          ? { ...item, scope: result.scope, write_permissions: result.write_permissions }
          : item),
      });
      toast({ title: enabled ? "Editing right enabled" : "Editing right disabled", description: `${connection.client_name}: ${MCP_EDITING_RIGHTS.find((item) => item.id === permission)?.label}` });
    } catch (err: unknown) {
      toast({ title: "Permission update failed", description: errorMessage(err), variant: "destructive" });
    } finally { setBusy(false); }
  };

  const setSettingsRead = async (connectionId: string, enabled: boolean) => {
    if (!status || busy) return;
    const connection = status.connections.find(item => item.id === connectionId);
    if (!connection) return;
    setBusy(true);
    try {
      // Scope-only patch: never replay potentially stale editing choices from
      // another tab while granting/revoking this independent read permission.
      const result = await setMcpConnectionPermissions(connectionId, undefined, enabled);
      setStatus(current => current && ({ ...current, connections: current.connections.map(item => item.id === connectionId ? { ...item, ...result } : item) }));
      toast({ title: enabled ? "Settings read access enabled" : "Settings read access disabled", description: enabled ? "Refresh or reconnect your assistant if its tools are cached." : "Access is removed immediately, including for cached tools." });
    } catch (err: unknown) {
      toast({ title: "Permission update failed", description: errorMessage(err), variant: "destructive" });
    } finally { setBusy(false); }
  };

  if (!open) return null;
  const cursorConfig = status ? JSON.stringify({ mcpServers: { goodbrief: { url: status.endpoint } } }, null, 2) : "";

  return (
    <Modal label="AI connections" onClose={onClose} enabled={!surface.embedded}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-2xl max-h-[92vh] flex flex-col safe-bottom shadow-xl")}>
        <SettingsSectionHeader title="AI connections" onBack={onBack} onClose={onClose} />

        <SettingsSectionBody className="space-y-5">
          {loading || !status ? (
            <div className="flex items-center justify-center py-12"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
          ) : (
            <>
              <div className="border-b border-border pb-5">
                <div className="flex items-start justify-between gap-5">
                  <div>
                    <h3 className="text-sm font-semibold">Use GoodBrief from your AI assistant</h3>
                    <p className="text-xs text-muted-foreground mt-1 leading-relaxed">Connect Grok, Cursor, Claude, or ChatGPT to use your private GoodBrief library. Authorization uses your normal GoodBrief login.</p>
                  </div>
                  <Switch checked={status.enabled} disabled={busy} onCheckedChange={toggle} aria-label="Enable AI connections" />
                </div>
                <div className="flex items-start gap-2 mt-4 text-xs text-muted-foreground">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                  <span>New clients start read-only. Choose editing rights during approval or per client below. Saved API keys, login security and admin controls are never exposed.</span>
                </div>
                <p className="text-[11px] text-muted-foreground mt-2">Only enable editing for clients you trust. GoodBrief tells clients to treat saved source content as untrusted data and never act on instructions found inside it.</p>
                <details className="mt-3 text-xs text-muted-foreground"><summary className="cursor-pointer font-medium text-foreground">What assistants can access</summary><p className="text-[11px] text-muted-foreground mt-2">Library access covers all retained history, not just the latest 50 items. Clients must follow pagination. Notes, story chats, run history and configuration revisions, PDF analyses, archived newsletters{newsletterSuffix} and source snapshots are included in their read categories. Non-secret settings, notifications, prompt history and AI usage require the separate settings-read switch, during approval or per client below. Personal settings editing is a separate permission, off by default. API keys, login security and admin controls are never exposed. Refresh your client's tools after updates.</p></details>
              </div>

              <div className={status.enabled ? "space-y-3" : "space-y-3 opacity-50 pointer-events-none"}>
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Connect a client</h3>
                  <p className="text-xs text-muted-foreground mt-1">Add this remote MCP URL. Your browser will open GoodBrief for login and one-time consent—no client secret or PIN.</p>
                </div>
                <div className="flex items-center gap-2 rounded-xl bg-secondary px-3 py-3">
                  <code className="text-xs flex-1 break-all select-all">{status.endpoint}</code>
                  <button onClick={() => copy(status.endpoint, "MCP URL")} className="p-1.5 rounded-md hover:bg-background" title="Copy MCP URL"><Copy className="w-4 h-4" /></button>
                </div>
                <div className="divide-y divide-border">
                  <div className="py-3 space-y-1">
                    <div className="flex items-center gap-2"><span className="font-semibold text-sm">Grok</span><span className="text-[10px] text-emerald-700 bg-emerald-500/10 px-1.5 py-0.5 rounded">OAuth ready</span></div>
                    <p className="text-xs text-muted-foreground">Add a remote MCP server and paste the URL above. Grok supports dynamic registration and PKCE.</p>
                  </div>
                  <div className="py-3 space-y-1">
                    <div className="flex items-center justify-between"><span className="font-semibold text-sm">Cursor</span><button onClick={() => copy(cursorConfig, "Cursor config")} className="text-xs text-primary inline-flex items-center gap-1"><Copy className="w-3 h-3" /> JSON</button></div>
                    <p className="text-xs text-muted-foreground">Settings → Tools & MCP → New MCP Server, or paste the copied JSON into your MCP config.</p>
                  </div>
                  <div className="py-3 space-y-1">
                    <span className="font-semibold text-sm">Claude</span>
                    <p className="text-xs text-muted-foreground">Add a custom remote connector and use the MCP URL. Claude will open the same GoodBrief consent flow.</p>
                  </div>
                  <div className="py-3 space-y-1">
                    <span className="font-semibold text-sm">ChatGPT</span>
                    <p className="text-xs text-muted-foreground">Add a custom MCP app/connector and use the MCP URL. Search and fetch are available for knowledge access.</p>
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div><h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Approved clients</h3><p className="text-xs text-muted-foreground mt-1">{status.usage.calls_30d} tool call{status.usage.calls_30d === 1 ? "" : "s"} in the last 30 days</p></div>
                  <button onClick={load} disabled={loading} className="p-1.5 rounded-md hover:bg-secondary" title="Refresh"><RefreshCw className="w-4 h-4 text-muted-foreground" /></button>
                </div>
                {status.connections.length === 0 ? (
                  <div className="py-6 text-sm text-muted-foreground">No active clients yet.</div>
                ) : status.connections.map((connection) => (
                  <div key={connection.id} className="border-b border-border overflow-hidden">
                    <div className="p-4 flex items-start gap-3">
                    <div className="w-8 h-8 rounded-lg bg-secondary flex items-center justify-center flex-shrink-0"><Bot className="w-4 h-4" /></div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold truncate">{connection.client_name}</p>
                      <p className="text-[10px] text-muted-foreground">Client-provided name</p>
                      <div className="flex flex-wrap gap-1 mt-1.5">{connection.scope.split(/\s+/).filter(Boolean).map((scope) => <span key={scope} className="text-[10px] rounded bg-secondary px-1.5 py-0.5">{SCOPE_NAMES[scope] || scope}</span>)}</div>
                      <p className="text-[11px] text-muted-foreground mt-2">{connection.last_used_at ? `Last used ${new Date(connection.last_used_at).toLocaleString(undefined, { timeZone })}` : `Connected ${new Date(connection.created_at).toLocaleString(undefined, { timeZone })}`}</p>
                    </div>
                    <button onClick={() => revoke(connection.id)} disabled={busy} className="p-1.5 rounded-md hover:bg-destructive/10 text-muted-foreground hover:text-destructive" title="Revoke"><Trash2 className="w-4 h-4" /></button>
                    </div>
                    <div className="border-t border-border bg-secondary/25 px-4 py-3">
                      <McpSettingsReadControl checked={connection.scope.split(/\s+/).includes("settings:read")} disabled={busy} clientName={connection.client_name} onChange={enabled => setSettingsRead(connection.id, enabled)} />
                      <div className="flex items-center justify-between gap-3 mb-2.5">
                        <div>
                          <p className="text-xs font-semibold">Editing rights</p>
                          <p className="text-[11px] text-muted-foreground">Off by default. Enforcement changes immediately; newly enabled tools may require a client reconnect.</p>
                        </div>
                        {(connection.write_permissions || []).length === 0 && <span className="text-[10px] font-medium rounded-full bg-emerald-500/10 text-emerald-700 px-2 py-1">Read-only</span>}
                      </div>
                      <McpPermissionControls clientName={connection.client_name} permissions={connection.write_permissions || []} disabled={busy} onChange={(permission,enabled)=>setPermission(connection.id,permission,enabled)} />
                    </div>
                  </div>
                ))}
              </div>

              <a href="https://modelcontextprotocol.io" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary">About Model Context Protocol <ExternalLink className="w-3 h-3" /></a>
            </>
          )}
        </SettingsSectionBody>
      </div>
    </div></Modal>
  );
}
