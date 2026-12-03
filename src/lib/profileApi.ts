import { getIdToken, getCurrentUser } from "@/lib/firebase-auth";
import { http } from "@/lib/http";
import type { UserPreferences } from "@/lib/preferencesApi";

export interface Profile { display_name: string | null; preferences: UserPreferences }
let generation = 0;
const pending = new Map<string, Promise<Profile>>();

/** Share simultaneous reads only. No persistent profile cache, auth verdict or
 * cross-token sharing; a PWA resume always gets a new server read. */
export async function fetchProfile(expectedToken?: string): Promise<Profile> {
  const owner = getCurrentUser();
  const token = await getIdToken();
  if (!owner || !token) throw new Error("Not authenticated");
  if (getCurrentUser() !== owner || (expectedToken && expectedToken !== token)) throw new Error("Account session changed; retry profile read");
  const key = JSON.stringify([token, generation]);
  const existing = pending.get(key);
  if (existing) return existing;
  const request = http.get<Profile>("/api/auth/profile", { timeoutMs: 10000 }).then(async profile => {
    const currentToken = await getIdToken();
    if (getCurrentUser() !== owner || currentToken !== token) throw new Error("Account session changed; retry profile read");
    return profile;
  });
  pending.set(key, request);
  try { return await request; }
  finally { if (pending.get(key) === request) pending.delete(key); }
}

/** A read started before a save must never be reused by a post-save caller. */
export function invalidateProfileReads() { generation++; pending.clear(); }
