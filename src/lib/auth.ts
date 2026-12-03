import { errorMessage } from "@/lib/errorMessage";
/**
 * Wraps Firebase Auth and creates the API profile on signup.
 * Auth operations return the result and error to the caller.
 */
import {
  auth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut as fbSignOut,
  sendEmailVerification,
  updatePassword as fbUpdatePassword,
  type User,
} from "@/lib/firebase-auth";
import { http, ApiError } from "@/lib/http";
import { totpResolver } from "@/lib/multiFactorAuth";
import type { MultiFactorResolver } from "firebase/auth";

export { getIdToken } from "@/lib/firebase-auth";

export type AuthUser = {
  id: string;
  email?: string | undefined;
};

export type AuthError = { message: string; mfaResolver?: MultiFactorResolver };

export type AuthChangeEvent = "SIGNED_IN" | "SIGNED_OUT";

function mapFirebaseUser(u: User | null): AuthUser | null {
  if (!u) return null;
  return { id: u.uid, email: u.email || undefined };
}

/**
 * The current user (or null) in the shim's `{ id, email }` shape.
 * Synchronous — like Firebase's `auth.currentUser`, this is null until the
 * auth state has been restored on page load (same semantics the shim had).
 */
export function getCurrentUser(): AuthUser | null {
  return mapFirebaseUser(auth.currentUser);
}

/**
 * Create the Firebase account, send the verification email (redirecting back
 * to the app), then create the API-side profile row — the exact flow of the
 * shim's `auth.signUp`, including its error mapping.
 */
export async function signUp(opts: {
  email: string;
  password: string;
  displayName?: string;
}): Promise<{ data: { user: AuthUser | null } | null; error: AuthError | null }> {
  try {
    const cred = await createUserWithEmailAndPassword(auth, opts.email, opts.password);
    // Send email verification with redirect back to app
    await sendEmailVerification(cred.user, {
      url: window.location.origin,
    });
    // Create profile on the API side. The shim's raw fetch here never checked
    // res.ok, so an HTTP error from /api/auth/profile did not fail the signup
    // (the profile is created lazily by approval-status polling otherwise).
    // Preserve that: swallow ApiError, propagate network failures.
    try {
      await http.post("/api/auth/profile", {
        display_name: opts.displayName || opts.email.split("@")[0],
      });
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
    }
    return { data: { user: mapFirebaseUser(cred.user) }, error: null };
  } catch (err: unknown) {
    return { data: null, error: { message: errorMessage(err) } };
  }
}

/** Email/password sign-in (the shim's `auth.signInWithPassword`). */
export async function signIn(opts: {
  email: string;
  password: string;
}): Promise<{ data: { user: AuthUser | null } | null; error: AuthError | null }> {
  try {
    const cred = await signInWithEmailAndPassword(auth, opts.email, opts.password);
    return { data: { user: mapFirebaseUser(cred.user) }, error: null };
  } catch (err: unknown) {
    const resolver = totpResolver(err);
    return { data: null, error: { message: errorMessage(err), ...(resolver ? { mfaResolver: resolver } : {}) } };
  }
}

/** Sign out the current user (the shim's `auth.signOut`). */
export async function signOutUser(): Promise<{ error: AuthError | null }> {
  try {
    await fbSignOut(auth);
    return { error: null };
  } catch (err: unknown) {
    return { error: { message: errorMessage(err) } };
  }
}

/**
 * Change the current user's password (the shim's
 * `auth.updateUser({ password })`). Firebase may reject with
 * `auth/requires-recent-login` — callers re-authenticate via `signIn` first
 * (see ProfileSettings).
 */
export async function updatePassword(
  newPassword: string,
): Promise<{ data: { user: AuthUser | null } | null; error: AuthError | null }> {
  try {
    const u = auth.currentUser;
    if (!u) throw new Error("Not authenticated");
    await fbUpdatePassword(u, newPassword);
    return { data: { user: mapFirebaseUser(u) }, error: null };
  } catch (err: unknown) {
    return { data: null, error: { message: errorMessage(err) } };
  }
}

/**
 * Subscribe to auth state changes with the shim's callback semantics:
 * `("SIGNED_IN", { user })` on login/restore, `("SIGNED_OUT", null)` on
 * logout. Returns the unsubscribe function directly (the shim wrapped it in
 * `{ data: { subscription: { unsubscribe } } }`).
 */
export function onAuthChange(
  callback: (event: AuthChangeEvent, session: { user: AuthUser } | null) => void,
): () => void {
  return onAuthStateChanged(auth, (fbUser) => {
    if (fbUser) {
      callback("SIGNED_IN", { user: mapFirebaseUser(fbUser)! });
    } else {
      callback("SIGNED_OUT", null);
    }
  });
}
