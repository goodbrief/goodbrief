import { useEffect, useState } from "react";
import {
  auth,
  onAuthStateChanged,
  signOut,
  type User as FirebaseUser,
} from "@/lib/firebase-auth";

// Expose a User type compatible with existing code (id, email)
export type User = {
  id: string;
  email?: string;
  emailVerified?: boolean;
};

function mapUser(u: FirebaseUser | null): User | null {
  if (!u) return null;
  return { id: u.uid, email: u.email || undefined, emailVerified: u.emailVerified };
}

export function useAuth() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      setUser(mapUser(fbUser));
      setLoading(false);
    });
    return unsub;
  }, []);

  const handleSignOut = async () => {
    await signOut(auth);
  };

  /** Reload Firebase user and re-map (e.g. after email verification) */
  const refreshUser = async () => {
    const current = auth.currentUser;
    if (current) {
      await current.reload();
      // reload() refreshes the profile but can leave the cached JWT with
      // email_verified:false. Refresh it before the server verification gate.
      await current.getIdToken(true);
      if (auth.currentUser === current) setUser(mapUser(current));
    }
  };

  return { user, loading, signOut: handleSignOut, refreshUser };
}
