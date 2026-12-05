import { useRef, useState, useEffect } from "react";
import { updateCurrentUser, type User, type MultiFactorResolver } from "firebase/auth";
import { ApiError, http } from "@/lib/http";
import { auth } from "@/lib/firebase-auth";
import { reauthenticatePassword, securityError, totpResolver } from "@/lib/multiFactorAuth";
import { passkeysSupported, signInWithPasskey, type Passkey } from "@/lib/passkeys";
import TotpChallenge from "@/components/TotpChallenge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";

export type SecurityMethods = { passkeys: Passkey[]; totp: { uid: string; name: string; trusted: boolean }[]; totp_enabled: boolean };

/** Keeps passwords, codes and pending MFA credentials in component memory only. */
export function useReauthentication(knownMethods?: SecurityMethods | null) {
  const [open, setOpen] = useState(false);
  const [passwordOnly, setPasswordOnly] = useState(false);
  const [methods, setMethods] = useState<SecurityMethods | null>(null);
  const [password, setPassword] = useState("");
  const [resolver, setResolver] = useState<MultiFactorResolver | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ resolve: (user: User) => void; reject: (error: Error) => void; uid: string } | null>(null);
  useEffect(() => () => { pending.current?.reject(new Error("Verification cancelled.")); pending.current = null; }, []);

  const passwordUser = useRef<User | null>(null);
  const finish = async (user: User | null, fromPassword = false) => {
    const result = pending.current;
    const sameAccount = () => result && pending.current === result && auth.currentUser?.uid === result.uid && user?.uid === result.uid;
    if (!user || !sameAccount()) throw new Error("Please verify the same account again.");
    await user.getIdToken(true);
    if (fromPassword && !passwordOnly) {
      const session = await http.get<{ verification_required: boolean }>("/api/auth/security/session", {
        tokenForRequest: () => user.getIdToken(),
      });
      if (session.verification_required !== false) throw new ApiError("Verification required", 403, { code: "MFA_REQUIRED" });
      if (!sameAccount()) throw new Error("Verification cancelled.");
      await updateCurrentUser(auth, user);
    }
    if (!sameAccount()) throw new Error("Verification cancelled.");
    pending.current = null; passwordUser.current = null;
    setOpen(false); setPassword(""); setResolver(null); result.resolve(user);
  };
  const cancel = () => {
    const result = pending.current; pending.current = null; passwordUser.current = null;
    setOpen(false); setPassword(""); setResolver(null); result?.reject(new Error("Verification cancelled."));
  };
  const reauthenticate = (onlyPassword = false) => new Promise<User>((resolve, reject) => {
    pending.current?.reject(new Error("Verification restarted."));
    const user = auth.currentUser;
    if (!user) { reject(new Error("Please sign in again.")); return; }
    const request = { resolve, reject, uid: user.uid };
    pending.current = request;
    const available = onlyPassword || knownMethods ? Promise.resolve(knownMethods) : http.get<SecurityMethods>("/api/auth/security/methods");
    available.then((value) => {
      if (pending.current !== request) return;
      if (auth.currentUser?.uid !== user.uid) throw new Error("Please sign in again.");
      setMethods(value ?? null); setPasswordOnly(onlyPassword); setPassword(""); setResolver(null); setError(""); setOpen(true);
    }).catch(error => {
      if (pending.current === request) pending.current = null;
      reject(error);
    });
  });
  const hasPasskey = !passwordOnly && !!methods?.passkeys.length;
  const trusted = methods?.totp.filter(factor => factor.trusted).map(factor => factor.uid) ?? [];
  const allowPassword = !hasPasskey || trusted.length > 0;
  const dialog = <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) cancel(); }}>
    <DialogContent className="max-w-sm"><DialogHeader><DialogTitle>Verify your identity</DialogTitle><DialogDescription>Confirm your account before changing security settings.</DialogDescription></DialogHeader>
      {resolver ? <TotpChallenge resolver={resolver} allowedFactors={passwordOnly || !trusted.length ? undefined : trusted} onVerified={() => finish(passwordUser.current, true)} onCancel={cancel} /> : allowPassword && <form className="space-y-3" onSubmit={async (event) => {
        event.preventDefault(); setBusy(true); setError("");
        try {
          const user = auth.currentUser;
          if (!user || user.uid !== pending.current?.uid) throw new Error("Please sign in again.");
          passwordUser.current = user;
          await reauthenticatePassword(user, password); setPassword(""); await finish(user, true);
        }
        catch (err) { const next = totpResolver(err); setPassword(""); if (next) setResolver(next); else setError(securityError(err)); }
        finally { setBusy(false); }
      }}>
        <label htmlFor="security-password" className="block text-sm">Current password</label>
        <input id="security-password" type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required className="w-full rounded-lg bg-secondary p-3" />
        <button disabled={busy || !password} className="w-full rounded-lg bg-primary p-3 text-sm text-primary-foreground disabled:opacity-50">{busy ? "Verifying…" : "Continue"}</button>
      </form>}
      {!resolver && hasPasskey && passkeysSupported() && <button disabled={busy} type="button" className={allowPassword ? "rounded-lg border border-border p-3 text-sm" : "w-full rounded-lg bg-primary p-3 text-sm text-primary-foreground disabled:opacity-50"} onClick={async () => {
        setBusy(true); setError("");
        try { await signInWithPasskey(true); await finish(auth.currentUser); }
        catch (err) { setError(securityError(err)); }
        finally { setBusy(false); }
      }}>Verify with a passkey</button>}
      {!allowPassword && !passkeysSupported() && <p role="alert">Use a browser with passkey support to verify your identity.</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </DialogContent>
  </Dialog>;
  return { reauthenticate, dialog };
}
