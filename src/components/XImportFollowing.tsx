import { useNavigate } from "react-router-dom";
import { useSettingsSurface } from "./settings/SettingsSurface";
import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import { useState, useEffect, useCallback } from "react";
import { X, Loader2, Users, Check, Search, CheckSquare, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { http } from "@/lib/http";
import { useToast } from "@/hooks/use-toast";

// X logo SVG
const XLogo = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.748l7.73-8.835L1.254 2.25H8.08l4.259 5.632zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
  </svg>
);

// ── PKCE helpers ──────────────────────────────────────────────────────────────
function generateRandomString(length: number) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  const array = new Uint8Array(length);
  crypto.getRandomValues(array);
  return Array.from(array).map((b) => chars[b % chars.length]).join("");
}

async function sha256Base64Url(plain: string) {
  const encoder = new TextEncoder();
  const data = encoder.encode(plain);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}

interface Account {
  id: string;
  username: string;
  name: string;
  profile_image_url?: string;
}

type Step = "idle" | "waiting_callback" | "loading_following" | "select" | "importing" | "done";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: () => void;
}

const STORAGE_KEY = "x_oauth_pkce";

export default function XImportFollowing({ open, onOpenChange, onImported }: Props) {
  const navigate = useNavigate();
  const surface = useSettingsSurface();
  const { toast } = useToast();
  const [step, setStep] = useState<Step>("idle");
  const [following, setFollowing] = useState<Account[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);


  // ── Listen for OAuth callback (same-tab redirect) ─────────────────────────
  const handleOAuthCallback = useCallback(async (code: string, state: string) => {
    const stored = sessionStorage.getItem(STORAGE_KEY);
    if (!stored) { setError("OAuth session expired. Please try again."); setStep("idle"); return; }
    const { state: savedState, code_verifier, redirect_uri } = JSON.parse(stored);
    if (state !== savedState) { setError("OAuth state mismatch. Please try again."); setStep("idle"); return; }

    sessionStorage.removeItem(STORAGE_KEY);
    setStep("loading_following");

    try {
      const data = await http.post<{ following: Account[] }>("/api/auth/x-oauth", {
        action: "callback", code, redirect_uri, code_verifier,
      });
      const { following: list } = data;
      setFollowing(list || []);
      setSelected(new Set((list || []).map((a: Account) => a.username)));
      setStep("select");
    } catch (e: unknown) {
      setError(errorMessage(e));
      setStep("idle");
    }
    // Clean up URL params
    const url = new URL(window.location.href);
    url.searchParams.delete("code");
    url.searchParams.delete("state");
    navigate({pathname:url.pathname,search:url.search,hash:url.hash},{replace:true});
  }, [navigate]);

  // On mount / open, check if we're returning from X OAuth
  useEffect(() => {
    if (!open) return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const state = params.get("state");
    const stored = sessionStorage.getItem(STORAGE_KEY);
    if (code && state && stored) {
      handleOAuthCallback(code, state);
    }
  }, [open, handleOAuthCallback]);

  const startOAuth = async () => {
    setError(null);
    try {
      const codeVerifier = generateRandomString(64);
      const codeChallenge = await sha256Base64Url(codeVerifier);
      const state = generateRandomString(32);
      const redirectUri = window.location.origin + window.location.pathname;

      // Persist PKCE params before redirect
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ state, code_verifier: codeVerifier, redirect_uri: redirectUri }));

      const { url } = await http.post<{ url: string }>("/api/auth/x-oauth", {
        action: "authorize", redirect_uri: redirectUri, code_challenge: codeChallenge, state,
      });

      setStep("waiting_callback");
      window.location.href = url;
    } catch (e: unknown) {
      setError(errorMessage(e));
    }
  };

  const importSelected = async () => {
    if (selected.size === 0) return;
    setImporting(true);
    try {
      const accounts = following.filter((a) => selected.has(a.username)).map((a) => ({ username: a.username, name: a.name }));
      const { inserted, skipped } = await http.post<{ inserted: number; skipped: number }>("/api/auth/x-oauth", {
        action: "import", accounts,
      });
      toast({
        title: `Imported ${inserted} account${inserted !== 1 ? "s" : ""}`,
        description: skipped > 0 ? `${skipped} already in your feeds.` : "Initial sync running in background…",
      });
      setStep("done");
      onImported();
      setTimeout(() => { onOpenChange(false); setStep("idle"); setFollowing([]); setSelected(new Set()); }, 1500);
    } catch (e: unknown) {
      toast({ title: "Import failed", description: errorMessage(e), variant: "destructive" });
    } finally {
      setImporting(false);
    }
  };

  const toggleAll = () => {
    if (selected.size === filtered.length) setSelected(new Set());
    else setSelected(new Set(filtered.map((a) => a.username)));
  };

  const filtered = following.filter((a) =>
    !filter || a.username.toLowerCase().includes(filter.toLowerCase()) || a.name.toLowerCase().includes(filter.toLowerCase())
  );

  if (!open) return null;

  return (
    <Modal enabled={!surface.embedded} label="Import X following" onClose={() => onOpenChange(false)} closeDisabled={importing}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[85vh] flex flex-col safe-bottom shadow-xl")}>
        {/* Header */}
        {!surface.embedded && <div className="flex items-center justify-between px-5 py-4 border-b border-border flex-shrink-0">
          <h2 className="font-serif text-lg font-semibold flex items-center gap-2">
            <XLogo className="w-4 h-4" /> Import Following
          </h2>
          <button onClick={() => onOpenChange(false)} disabled={importing} className="p-1 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {/* ── idle / error ── */}
          {(step === "idle" || step === "waiting_callback") && (
            <div className="space-y-4 text-center py-4">
              <div className="w-14 h-14 rounded-full bg-secondary flex items-center justify-center mx-auto">
                <Users className="w-7 h-7 text-muted-foreground" />
              </div>
              <div>
                <p className="font-medium text-foreground">Import your X following list</p>
                <p className="text-sm text-muted-foreground mt-1">
                  Authorize with X to fetch all accounts you follow and add them as feeds in one click.
                </p>
              </div>
              {error && (
                <div className="rounded-lg bg-destructive/10 border border-destructive/30 px-3 py-2 text-sm text-destructive text-left">
                  {error}
                </div>
              )}
              <div className="rounded-lg bg-secondary/50 border border-border/50 px-3 py-2.5 text-xs text-muted-foreground space-y-1 text-left">
                <p className="font-medium text-foreground text-[11px] uppercase tracking-wide">What happens</p>
                <ul className="list-disc list-inside space-y-0.5">
                  <li>You'll be redirected to X to authorize read access</li>
                  <li>We fetch your following list (up to 1,000 accounts)</li>
                  <li>You pick which accounts to add as feeds</li>
                  <li>Your saved X bearer token powers every subsequent feed sync</li>
                  <li>We never post or write to your account</li>
                </ul>
              </div>
              <Button onClick={startOAuth} disabled={step === "waiting_callback"} className="w-full gap-2">
                {step === "waiting_callback"
                  ? <><Loader2 className="w-4 h-4 animate-spin" />Waiting for X authorization…</>
                  : <><XLogo className="w-4 h-4" />Connect X & fetch following</>}
              </Button>
            </div>
          )}

          {/* ── loading following ── */}
          {step === "loading_following" && (
            <div className="flex flex-col items-center justify-center py-12 gap-3">
              <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
              <p className="text-sm text-muted-foreground">Fetching your following list…</p>
            </div>
          )}

          {/* ── select accounts ── */}
          {step === "select" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-sm text-muted-foreground">
                  {following.length} account{following.length !== 1 ? "s" : ""} · {selected.size} selected
                </p>
                <button onClick={toggleAll} className="text-xs text-primary hover:underline flex items-center gap-1">
                  {selected.size === filtered.length ? <CheckSquare className="w-3.5 h-3.5" /> : <Square className="w-3.5 h-3.5" />}
                  {selected.size === filtered.length ? "Deselect all" : "Select all"}
                </button>
              </div>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter accounts…" className="pl-9" />
              </div>
              <div className="space-y-1 max-h-64 overflow-y-auto pr-0.5">
                {filtered.map((account) => {
                  const isSelected = selected.has(account.username);
                  return (
                    <button
                      key={account.username}
                      onClick={() => setSelected((prev) => {
                        const next = new Set(prev);
                        if (next.has(account.username)) next.delete(account.username);
                        else next.add(account.username);
                        return next;
                      })}
                      className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-left transition-colors ${
                        isSelected ? "bg-primary/10 border border-primary/20" : "bg-secondary/40 hover:bg-secondary border border-transparent"
                      }`}
                    >
                      {account.profile_image_url ? (
                        <img src={account.profile_image_url} alt={account.name} className="w-8 h-8 rounded-full flex-shrink-0 object-cover" />
                      ) : (
                        <div className="w-8 h-8 rounded-full bg-muted flex items-center justify-center flex-shrink-0">
                          <XLogo className="w-3.5 h-3.5 text-muted-foreground" />
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{account.name}</p>
                        <p className="text-xs text-muted-foreground truncate">@{account.username}</p>
                      </div>
                      {isSelected && <Check className="w-4 h-4 text-primary flex-shrink-0" />}
                    </button>
                  );
                })}
                {filtered.length === 0 && (
                  <p className="text-sm text-muted-foreground text-center py-6">No accounts match your filter.</p>
                )}
              </div>
            </div>
          )}

          {/* ── done ── */}
          {step === "done" && (
            <div className="flex flex-col items-center justify-center py-12 gap-3">
              <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center">
                <Check className="w-6 h-6 text-primary" />
              </div>
              <p className="text-sm text-muted-foreground">Feeds added! Syncing in background…</p>
            </div>
          )}
        </div>

        {/* Footer — only shown in select step */}
        {step === "select" && (
          <div className="px-5 py-4 border-t border-border flex-shrink-0 flex gap-2">
            <Button variant="outline" disabled={importing} onClick={() => onOpenChange(false)} className="flex-1">Cancel</Button>
            <Button onClick={importSelected} disabled={importing || selected.size === 0} className="flex-1 gap-2">
              {importing ? <><Loader2 className="w-4 h-4 animate-spin" />Importing…</> : <>Add {selected.size} feed{selected.size !== 1 ? "s" : ""}</>}
            </Button>
          </div>
        )}
      </div>
    </div></Modal>
  );
}
