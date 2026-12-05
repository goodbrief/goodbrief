import { useState } from "react";
import type { MultiFactorResolver } from "firebase/auth";
import { resolveTotp, securityError, totpFactors } from "@/lib/multiFactorAuth";

export default function TotpChallenge({ resolver, allowedFactors, onVerified, onCancel }: {
  resolver: MultiFactorResolver;
  allowedFactors?: string[];
  onVerified: () => void | Promise<void>;
  onCancel: () => void;
}) {
  const factors = totpFactors(resolver).filter(factor => !allowedFactors || allowedFactors.includes(factor.uid));
  const [factorUid, setFactorUid] = useState(factors[0]?.uid || "");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <form className="space-y-3" onSubmit={async (event) => {
    event.preventDefault(); setBusy(true); setError("");
    try { await resolveTotp(resolver, factorUid, code); setCode(""); await onVerified(); }
    catch (err) { setError(securityError(err)); setCode(""); }
    finally { setBusy(false); }
  }}>
    <p className="text-sm">Enter the code from your authenticator app.</p>
    {factors.length > 1 && <select aria-label="Authenticator app" value={factorUid} onChange={(e) => setFactorUid(e.target.value)} className="w-full rounded-lg bg-secondary p-3">
      {factors.map((factor, index) => <option key={factor.uid} value={factor.uid}>{factor.displayName || `Authenticator ${index + 1}`}</option>)}
    </select>}
    {factors.length ? <input aria-label="Authenticator code" autoFocus autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className="w-full rounded-lg bg-secondary p-3 text-center tracking-widest" required /> : <p role="alert" className="text-sm text-destructive">This account needs an unsupported verification method. Contact support.</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <button disabled={busy || code.length !== 6 || !factorUid} className="w-full rounded-lg bg-primary p-3 text-sm text-primary-foreground disabled:opacity-50">{busy ? "Verifying…" : "Verify code"}</button>
    <button type="button" disabled={busy} onClick={onCancel} className="w-full p-2 text-sm text-muted-foreground">Cancel</button>
    <p className="text-xs text-muted-foreground">Lost access? Use a registered passkey to sign in, or contact support for account recovery.</p>
  </form>;
}
