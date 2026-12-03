import { useEffect, useRef, useState, type ReactNode } from "react";
import { onIdTokenChanged } from "firebase/auth";
import { auth } from "@/lib/firebase-auth";
import { ApiError, http } from "@/lib/http";
import { passkeysSupported, signInWithPasskey } from "@/lib/passkeys";
import { securityChangeActive } from "@/lib/securityFlow";
import { RefreshCw } from "lucide-react";

export default function AccountSecurityGate({ userId, emailVerified, signOut, onVerificationRestored, children }: {
  userId?: string; emailVerified?: boolean; signOut: () => Promise<void>; onVerificationRestored?: () => void; children: ReactNode;
}) {
  const [state, setState] = useState<"checking" | "allowed" | "verify" | "error">("checking");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const verificationRequired = useRef(false);
  useEffect(() => {
    if (!userId || !emailVerified) return;
    let cancelled = false, sequence = 0;
    const check = async () => {
      if (securityChangeActive()) return;
      const request = ++sequence;
      try {
        const result = await http.get<{ verification_required: boolean }>("/api/auth/security/session");
        if (!cancelled && request === sequence && !securityChangeActive()) {
          if (result.verification_required) verificationRequired.current = true;
          else if (verificationRequired.current) {
            verificationRequired.current = false;
            onVerificationRestored?.();
          }
          setState(result.verification_required ? "verify" : "allowed");
        }
      } catch (err) {
        if (cancelled || request !== sequence || securityChangeActive()) return;
        if (err instanceof ApiError && (err.body as { code?: string })?.code === "APPROVAL_REQUIRED") setState("allowed");
        else { setState("error"); setError("We couldn’t check your account security. Please retry."); }
      }
    };
    const recheck = () => { void check(); };
    const required = () => { if (!securityChangeActive()) { sequence++; verificationRequired.current = true; setState("verify"); } };
    const unsubscribe = onIdTokenChanged(auth, recheck);
    window.addEventListener("goodbrief:security-recheck", recheck);
    window.addEventListener("goodbrief:mfa-required", required);
    return () => { cancelled = true; unsubscribe(); window.removeEventListener("goodbrief:security-recheck", recheck); window.removeEventListener("goodbrief:mfa-required", required); };
  }, [userId, emailVerified, revision, onVerificationRestored]);
  if (!userId || !emailVerified || state === "allowed") return <>{children}</>;
  if (state === "checking") return <div role="status" aria-label="Loading GoodBrief" className="flex min-h-[100dvh] items-center justify-center bg-background">
    <RefreshCw aria-hidden="true" className="h-5 w-5 animate-spin text-muted-foreground" />
  </div>;
  return <div className="flex min-h-[100dvh] items-center justify-center bg-background p-6"><div className="w-full max-w-sm space-y-4">
    <h1 className="font-serif text-xl font-semibold">{state === "error" ? "Account security check" : "Verify it’s you"}</h1>
    {state === "verify" && <>
      <p className="text-sm text-muted-foreground">Your account has two-factor protection. Use a registered passkey to continue, or sign out and sign in with your password and authenticator app.</p>
      {passkeysSupported() && <button disabled={busy} className="w-full rounded-lg bg-primary p-3 text-primary-foreground disabled:opacity-50" onClick={async () => {
        setBusy(true); setError("");
        try { await signInWithPasskey(true); setRevision((value) => value + 1); }
        catch (err) { setError(err instanceof Error ? err.message : "Passkey verification failed."); }
        finally { setBusy(false); }
      }}>{busy ? "Verifying…" : "Verify with a passkey"}</button>}
    </>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {state === "error" && <button className="w-full rounded-lg border p-3" onClick={() => { setState("checking"); setError(""); setRevision((value) => value + 1); }}>Retry</button>}
    <button disabled={busy} className="w-full p-2 text-sm text-muted-foreground" onClick={() => { void signOut().catch(() => setError("Sign-out failed. Please retry.")); }}>Sign out</button>
  </div></div>;
}
