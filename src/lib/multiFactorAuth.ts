import {
  EmailAuthProvider,
  getMultiFactorResolver,
  multiFactor,
  reauthenticateWithCredential,
  TotpMultiFactorGenerator,
  type MultiFactorError,
  type MultiFactorResolver,
  type TotpSecret,
} from "firebase/auth";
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

export async function reauthenticatePassword(password: string) {
  const user = auth.currentUser;
  if (!user?.email) throw new Error("Please sign in again.");
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
  await user.getIdToken(true);
}

export function enrolledTotpFactors() {
  const user = auth.currentUser;
  return user ? multiFactor(user).enrolledFactors.filter((factor) => factor.factorId === TotpMultiFactorGenerator.FACTOR_ID) : [];
}

export async function beginTotpEnrollment(): Promise<TotpSecret> {
  const user = auth.currentUser;
  if (!user?.emailVerified) throw new Error("Verify your email before adding an authenticator app.");
  return TotpMultiFactorGenerator.generateSecret(await multiFactor(user).getSession());
}

export async function finishTotpEnrollment(secret: TotpSecret, code: string) {
  const user = auth.currentUser;
  if (!user) throw new Error("Please sign in again.");
  if (!/^\d{6}$/.test(code)) throw new Error("Enter a six-digit code.");
  await multiFactor(user).enroll(TotpMultiFactorGenerator.assertionForEnrollment(secret, code), "Authenticator app");
  await user.getIdToken(true);
}

export async function removeTotpFactor(uid: string) {
  const user = auth.currentUser;
  if (!user) throw new Error("Please sign in again.");
  await multiFactor(user).unenroll(uid);
  // Removing the last Firebase factor can sign the user out. The caller must
  // handle that normally rather than assuming the old session is still valid.
  if (auth.currentUser) await auth.currentUser.getIdToken(true);
}

export function securityError(error: unknown): string {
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
