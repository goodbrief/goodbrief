import {
  EmailAuthProvider,
  getMultiFactorResolver,
  multiFactor,
  reauthenticateWithCredential,
  TotpMultiFactorGenerator,
  type MultiFactorError,
  type MultiFactorResolver,
  type TotpSecret,
  type User,
  updateCurrentUser,
} from "firebase/auth";
import { ApiError } from "@/lib/http";
import { auth } from "@/lib/firebase-auth";

export function totpResolver(error: unknown): MultiFactorResolver | null {
  if ((error as { code?: string })?.code !== "auth/multi-factor-auth-required") return null;
  return getMultiFactorResolver(auth, error as MultiFactorError);
}

export function totpFactors(resolver: MultiFactorResolver) {
  return resolver.hints.filter((hint) => hint.factorId === TotpMultiFactorGenerator.FACTOR_ID);
}

export async function resolveTotp(resolver: MultiFactorResolver, factorUid: string, code: string) {
  if (!/^\d{6}$/.test(code) || !totpFactors(resolver).some((factor) => factor.uid === factorUid)) {
    throw new Error("Enter the six-digit code from your authenticator app.");
  }
  return resolver.resolveSignIn(TotpMultiFactorGenerator.assertionForSignIn(factorUid, code));
}

export async function reauthenticatePassword(user: User, password: string) {
  if (!user?.email) throw new Error("Please sign in again.");
  // updateCurrentUser installs a copy. Verify the original in memory so a
  // cancelled enrollment or an untrusted factor cannot downgrade the reader.
  if (auth.currentUser !== user) throw new Error("Please verify your identity again.");
  await updateCurrentUser(auth, user);
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
}

export function enrolledTotpFactors(user: User) {
  return user ? multiFactor(user).enrolledFactors.filter((factor) => factor.factorId === TotpMultiFactorGenerator.FACTOR_ID) : [];
}

export async function beginTotpEnrollment(user: User): Promise<TotpSecret> {
  if (!user?.emailVerified) throw new Error("Verify your email before adding an authenticator app.");
  return TotpMultiFactorGenerator.generateSecret(await multiFactor(user).getSession());
}

export async function finishTotpEnrollment(user: User, secret: TotpSecret, code: string) {
  if (!user) throw new Error("Please sign in again.");
  if (!/^\d{6}$/.test(code)) throw new Error("Enter a six-digit code.");
  await multiFactor(user).enroll(TotpMultiFactorGenerator.assertionForEnrollment(secret, code), "Authenticator app");
  await user.getIdToken(true);
}

export async function removeTotpFactor(user: User, uid: string) {
  if (!user) throw new Error("Please sign in again.");
  await multiFactor(user).unenroll(uid);
}

export function isMfaRequired(error: unknown) {
  if (!(error instanceof ApiError) || error.status !== 403) return false;
  const body = error.body as { code?: string; error?: string } | undefined;
  // Older API builds used this exact denial inside the transaction.
  return body?.code === "MFA_REQUIRED" || (!body?.code && body?.error === "Use a registered passkey or authenticator app first");
}

export function securityError(error: unknown): string {
  if (isMfaRequired(error)) return "This session was verified with a password only. Verify with a passkey, then try again.";
  switch ((error as { code?: string })?.code) {
    case "auth/invalid-verification-code": return "That code was not accepted. Try the latest code from your app.";
    case "auth/invalid-multi-factor-session":
    case "auth/multi-factor-info-not-found":
    case "auth/session-expired": return "Verification expired. Start again.";
    case "auth/invalid-credential":
    case "auth/wrong-password": return "Your password was not accepted.";
    case "auth/too-many-requests": return "Too many attempts. Please try again later.";
    case "auth/requires-recent-login": return "Please verify your identity again.";
    case "auth/operation-not-allowed": return "Authenticator setup is not available yet. Please contact GoodBrief support.";
    default: return error instanceof Error ? error.message : "Verification failed. Please try again.";
  }
}
