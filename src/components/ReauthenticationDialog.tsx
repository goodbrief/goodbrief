import { useRef, useState, useEffect } from "react";
import type { MultiFactorResolver } from "firebase/auth";
import { auth } from "@/lib/firebase-auth";
import { reauthenticatePassword, securityError, totpResolver } from "@/lib/multiFactorAuth";
import { passkeysSupported, signInWithPasskey } from "@/lib/passkeys";
import TotpChallenge from "@/components/TotpChallenge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";

/** Keeps passwords, codes and pending MFA credentials in component memory only. */
export function useReauthentication() {
  const [open, setOpen] = useState(false);
  const [passwordOnly, setPasswordOnly] = useState(false);
  const [password, setPassword] = useState("");
  const [resolver, setResolver] = useState<MultiFactorResolver | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ resolve: () => void; reject: (error: Error) => void; uid: string } | null>(null);
  useEffect(() => () => { pending.current?.reject(new Error("Verification cancelled.")); pending.current = null; }, []);

  const finish = async () => {
    if (auth.currentUser?.uid !== pending.current?.uid) throw new Error("Please use a passkey for the same account.");
    await auth.currentUser.getIdToken(true);
    const result = pending.current; pending.current = null;
    setOpen(false); setPassword(""); setResolver(null); result?.resolve();
  };
  const cancel = () => {
    const result = pending.current; pending.current = null;
    setOpen(false); setPassword(""); setResolver(null); result?.reject(new Error("Verification cancelled."));
  };
  const reauthenticate = (onlyPassword = false) => new Promise<void>((resolve, reject) => {
    pending.current?.reject(new Error("Verification restarted."));
    if (!auth.currentUser) { reject(new Error("Please sign in again.")); return; }
    pending.current = { resolve, reject, uid: auth.currentUser.uid };
    setPasswordOnly(onlyPassword); setPassword(""); setResolver(null); setError(""); setOpen(true);
  });
  const dialog = <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) cancel(); }}>
    <DialogContent className="max-w-sm"><DialogHeader><DialogTitle>Verify your identity</DialogTitle><DialogDescription>Confirm your account before changing security settings.</DialogDescription></DialogHeader>
      {resolver ? <TotpChallenge resolver={resolver} onVerified={finish} onCancel={cancel} /> : <form className="space-y-3" onSubmit={async (event) => {
        event.preventDefault(); setBusy(true); setError("");
        try { await reauthenticatePassword(password); setPassword(""); await finish(); }
        catch (err) { const next = totpResolver(err); setPassword(""); if (next) setResolver(next); else setError(securityError(err)); }
        finally { setBusy(false); }
      }}>
        <label htmlFor="security-password" className="block text-sm">Current password</label>
        <input id="security-password" type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required className="w-full rounded-lg bg-secondary p-3" />
        <button disabled={busy || !password} className="w-full rounded-lg bg-primary p-3 text-sm text-primary-foreground disabled:opacity-50">{busy ? "Verifying…" : "Continue"}</button>
      </form>}
      {!resolver && !passwordOnly && passkeysSupported() && <button disabled={busy} type="button" className="rounded-lg border border-border p-3 text-sm" onClick={async () => {
        setBusy(true); setError("");
        try { await signInWithPasskey(true); await finish(); }
        catch (err) { setError(securityError(err)); }
        finally { setBusy(false); }
      }}>Use a passkey</button>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </DialogContent>
  </Dialog>;
  return { reauthenticate, dialog };
}
