import { useEffect, useState } from "react";
import type { TotpSecret, User } from "firebase/auth";
import { auth, signOut } from "@/lib/firebase-auth";
import { http } from "@/lib/http";
import { beginTotpEnrollment, isMfaRequired, enrolledTotpFactors, finishTotpEnrollment, removeTotpFactor, securityError } from "@/lib/multiFactorAuth";
import { passkeysSupported, registerPasskey } from "@/lib/passkeys";
import { duringSecurityChange } from "@/lib/securityFlow";
import { toast } from "@/hooks/use-toast";
import { useReauthentication, type SecurityMethods } from "@/components/ReauthenticationDialog";
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel } from "@/components/ui/alert-dialog";

export default function AccountSecuritySettings() {
  const [methods, setMethods] = useState<SecurityMethods | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [enrollment, setEnrollment] = useState<{ id: string; user: User; secret: TotpSecret } | null>(null);
  const [code, setCode] = useState("");
  const [remove, setRemove] = useState<{ kind: "passkeys" | "totp"; id: string; name: string } | null>(null);
  const { reauthenticate, dialog } = useReauthentication(methods);
  const clearEnrollment = () => { setEnrollment(null); setCode(""); };
  const reload = async () => setMethods(await http.get<SecurityMethods>("/api/auth/security/methods"));
  useEffect(() => { let active = true;
    http.get<SecurityMethods>("/api/auth/security/methods").then((value) => { if (active) setMethods(value); }).catch(() => { if (active) setError("Couldn’t load security settings. Retry to continue."); });
    return () => { active = false; };
  }, []);

  const run = async (operation: () => Promise<void>) => {
    setBusy(true); setError(""); setMessage("");
    try { await duringSecurityChange(operation); }
    catch (err) {
      const description = securityError(err);
      // The gate may unmount settings as soon as the session recheck returns.
      if (isMfaRequired(err)) toast({ title: description, variant: "destructive" });
      else setError(description);
    }
    finally { setBusy(false); }
  };
  const nativeUser = async (user: User) => {
    return (await user.getIdTokenResult()).signInProvider === "custom" ? reauthenticate(true) : user;
  };
  const startTotp = () => run(async () => {
    const verified = await reauthenticate();
    // Obtain the one-use ticket with strong proof before Firebase enrollment.
    const { id } = await http.post<{ id: string }>("/api/auth/security/totp/enrollment/start", {}, { retry: false });
    const user = await nativeUser(verified);
    const secret = await beginTotpEnrollment(user);
    setEnrollment({ id, user, secret }); setCode("");
  });

  return <section aria-label="Account security" className="space-y-4">
    <div><h3 className="text-sm font-semibold">Two-factor authentication</h3><p className="mt-1 text-xs text-muted-foreground">Use a passkey or your password plus an authenticator code. Add a second method for recovery.</p></div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {message && <p role="status" className="text-sm">{message}</p>}
    {!methods ? <button disabled={busy} className="text-sm underline" onClick={() => void run(reload)}>Load security settings</button> : <>
      <div className="space-y-2"><h4 className="text-sm font-medium">Passkeys</h4>
        <p className="text-xs text-muted-foreground">Verify with your device’s fingerprint, face, screen lock or security key. Password-only sessions cannot access your GoodBrief data after setup.</p>
        {methods.passkeys.map((key) => <div key={key.id} className="flex items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm"><span className="min-w-0 break-words">{key.name}</span><button disabled={busy || !!enrollment} className="text-destructive disabled:opacity-50" onClick={() => setRemove({ kind: "passkeys", id: key.id, name: key.name })}>Remove</button></div>)}
        {passkeysSupported() ? <><input aria-label="Passkey name" placeholder="Passkey name, e.g. iPhone" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} className="w-full rounded-lg bg-secondary p-3 text-sm" />
          <button disabled={busy || !!enrollment || !name.trim() || methods.passkeys.length >= 10} className="w-full rounded-lg border border-border p-3 text-sm disabled:opacity-50" onClick={() => void run(async () => { await reauthenticate(); await registerPasskey(name.trim()); setName(""); await reload(); setMessage("Passkey added."); })}>Add passkey</button></> : <p className="text-xs text-muted-foreground">Use a browser with passkey support to add a passkey.</p>}
      </div>
      <div className="space-y-2"><h4 className="text-sm font-medium">Authenticator app</h4>
        <p className="text-xs text-muted-foreground">Works with Google Authenticator, Microsoft Authenticator, 1Password and other TOTP apps.</p>
        {methods.totp.map((factor) => <div key={factor.uid} className="flex items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm"><span>{factor.name}{!factor.trusted && <span className="block text-xs text-destructive">Setup incomplete. Remove and add again to use this as a GoodBrief recovery method.</span>}</span><button disabled={busy || !!enrollment} className="text-destructive disabled:opacity-50" onClick={() => setRemove({ kind: "totp", id: factor.uid, name: factor.name })}>Remove</button></div>)}
        {!methods.totp_enabled && <p className="text-xs text-muted-foreground">Authenticator setup is awaiting activation by GoodBrief.</p>}
        {!enrollment && <button disabled={busy || !methods.totp_enabled} className="w-full rounded-lg border border-border p-3 text-sm disabled:opacity-50" onClick={startTotp}>Add authenticator app</button>}
        {enrollment && <form className="space-y-3 rounded-lg border border-border p-3" onSubmit={(event) => { event.preventDefault(); void run(async () => {
          const user = enrollment.user;
          if (auth.currentUser?.uid !== user.uid) throw new Error("Please sign in again.");
          const before = new Set(enrolledTotpFactors(user).map((factor) => factor.uid));
          await finishTotpEnrollment(user, enrollment.secret, code);
          const added = enrolledTotpFactors(user).find((factor) => !before.has(factor.uid));
          if (!added) throw new Error("Couldn’t confirm the new authenticator. Sign in and retry setup.");
          await http.post("/api/auth/security/totp/enrollment/finish", { id: enrollment.id, factor_uid: added.uid }, { retry: false, tokenForRequest: () => user.getIdToken() });
          await signOut(auth); clearEnrollment();
        }); }}>
          <p className="text-sm">In your authenticator app, add a time-based account named GoodBrief and enter this setup key:</p>
          <code className="block select-all break-all rounded bg-secondary p-3 text-sm">{enrollment.secret.secretKey}</code>
          <p className="text-xs text-muted-foreground">Keep this key private. Complete setup within five minutes. Sign in again after setup to verify your new method.</p>
          <input aria-label="New authenticator code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className="w-full rounded-lg bg-secondary p-3 text-center tracking-widest" />
          <button disabled={busy || code.length !== 6} className="w-full rounded-lg bg-primary p-3 text-sm text-primary-foreground disabled:opacity-50">Verify and enable</button>
          <button type="button" disabled={busy} className="w-full p-2 text-sm" onClick={clearEnrollment}>Cancel setup</button>
        </form>}
      </div>
      <p className="text-xs text-muted-foreground">Keep a second passkey on another device or an authenticator backup. If you lose every method, contact support; a password reset alone does not remove two-factor protection.</p>
    </>}
    {dialog}
    <AlertDialog open={!!remove} onOpenChange={(value) => { if (!value && !busy) setRemove(null); }}><AlertDialogContent><AlertDialogHeader>
      <AlertDialogTitle>Remove {remove?.name}?</AlertDialogTitle><AlertDialogDescription>This method will stop granting access. Removing your last method turns off GoodBrief two-factor protection. You’ll be signed out after removal.</AlertDialogDescription>
    </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel><button disabled={busy} className="rounded-lg bg-destructive p-3 text-sm text-destructive-foreground" onClick={() => void run(async () => {
      if (!remove) return;
      setRemove(null);
      const verified = await reauthenticate();
      const native = remove.kind === "totp" ? await nativeUser(verified) : null;
      await http.post(`/api/auth/security/${remove.kind}/${encodeURIComponent(remove.id)}/remove`, { confirm: true }, { retry: false });
      if (native) {
        await removeTotpFactor(native, remove.id);
      } else {
        setMethods(current => current && ({ ...current, passkeys: current.passkeys.filter(key => key.id !== remove.id) }));
        toast({ title: "Passkey removed. Sign in again." });
      }
      await signOut(auth);
    })}>{busy ? "Removing…" : "Remove method"}</button></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </section>;
}
