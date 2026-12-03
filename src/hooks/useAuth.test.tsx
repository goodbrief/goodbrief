import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ user: { uid: "alice", email: "alice@example.test", emailVerified: false, reload: vi.fn(), getIdToken: vi.fn() } }));
vi.mock("@/lib/firebase-auth", () => ({ auth: { currentUser: state.user },
  onAuthStateChanged: (_auth: unknown, callback: (user: unknown) => void) => { callback(state.user); return () => {}; }, signOut: vi.fn() }));
import { useAuth } from "./useAuth";
afterEach(cleanup);
describe("email verification handoff", () => {
  it("refreshes the cached JWT before entering the verified-email security gate", async () => {
    state.user.emailVerified = false;
    state.user.reload.mockImplementation(async () => { state.user.emailVerified = true; });
    let release: () => void;
    state.user.getIdToken.mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
    const { result } = renderHook(useAuth);
    expect(result.current.user?.emailVerified).toBe(false);
    let refresh: Promise<void>;
    act(() => { refresh = result.current.refreshUser(); });
    await waitFor(() => expect(state.user.getIdToken).toHaveBeenCalledWith(true));
    expect(result.current.user?.emailVerified).toBe(false);
    await act(async () => { release(); await refresh; });
    expect(result.current.user?.emailVerified).toBe(true);
  });
});
