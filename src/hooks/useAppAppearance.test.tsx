import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "next-themes";
import { useAppAppearance } from "./useAppAppearance";
import AppearanceSettings from "@/components/AppearanceSettings";
import { cacheAppearance, normalizeAppearance, publishAppearance, readAppearance } from "@/lib/appearance";
import { http } from "@/lib/http";
import { saveUserPreferences } from "@/lib/preferencesApi";
import { getCurrentUser, getIdToken } from "@/lib/firebase-auth";

vi.mock("@/lib/http", () => ({ http: { get: vi.fn() } }));
vi.mock("@/lib/preferencesApi", () => ({ saveUserPreferences: vi.fn() }));
vi.mock("@/lib/firebase-auth", () => ({ getCurrentUser: vi.fn(), getIdToken: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
function Session({ userId, settings = false }: { userId?: string; settings?: boolean }) {
  useAppAppearance(userId);
  return settings ? <AppearanceSettings open onClose={() => {}} /> : <main>Reader without sidebar</main>;
}
const app = (userId?: string, settings = false) => (
  <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
    <Session userId={userId} settings={settings} />
  </ThemeProvider>
);
const profile = (theme = "swiss", colorMode = "dark") => ({ preferences: { theme, colorMode } });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  document.documentElement.className = "";
  vi.mocked(http.get).mockResolvedValue(profile());
  vi.mocked(saveUserPreferences).mockResolvedValue(undefined);
  vi.mocked(getCurrentUser).mockReturnValue({ uid: "alice" } as ReturnType<typeof getCurrentUser>);
  vi.mocked(getIdToken).mockResolvedValue("alice-test-token");
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("session-owned appearance", () => {
  it("restores saved style and color mode without mounting a sidebar", async () => {
    render(app("alice"));
    await waitFor(() => expect(document.documentElement).toHaveClass("theme-swiss", "dark"));
    expect(readAppearance("alice")).toEqual({ theme: "swiss", colorMode: "dark" });
    expect(http.get).toHaveBeenCalledWith("/api/auth/profile", { timeoutMs: 10000 });
  });

  it("uses only this user's cached appearance immediately and preserves it offline", async () => {
    cacheAppearance("alice", { theme: "apple", colorMode: "light" });
    vi.mocked(http.get).mockRejectedValue(new Error("offline"));
    render(app("alice"));
    expect(document.documentElement).toHaveClass("theme-apple");
    await waitFor(() => expect(document.documentElement).toHaveClass("light"));
    expect(document.documentElement).not.toHaveClass("theme-swiss");
  });

  it("ignores old-account responses, clears on logout, and never fetches while signed out", async () => {
    const old = deferred<ReturnType<typeof profile>>();
    vi.mocked(http.get).mockReturnValueOnce(old.promise);
    const view = render(app("alice"));
    await waitFor(() => expect(http.get).toHaveBeenCalledTimes(1));
    vi.mocked(getCurrentUser).mockReturnValue({ uid: "bob" } as ReturnType<typeof getCurrentUser>);
    vi.mocked(getIdToken).mockResolvedValue("bob-test-token");
    view.rerender(app("bob"));
    await waitFor(() => expect(document.documentElement).toHaveClass("theme-swiss", "dark"));
    await act(async () => { old.resolve(profile("bloomberg", "light")); });
    expect(document.documentElement).not.toHaveClass("theme-bloomberg");
    expect(localStorage.getItem("gb-appearance:alice")).toBeNull();
    view.rerender(app(undefined));
    await waitFor(() => expect(document.documentElement).not.toHaveClass("theme-swiss", "dark"));
    expect(http.get).toHaveBeenCalledTimes(2);
  });

  it("does not inherit prior-account appearance when the new account has no preference", async () => {
    cacheAppearance("alice", { theme: "bloomberg", colorMode: "dark" });
    vi.mocked(http.get).mockResolvedValue({ preferences: {} });
    render(app("bob"));
    await waitFor(() => expect(readAppearance("bob")).toEqual({ theme: "standard", colorMode: "system" }));
    expect(document.documentElement).not.toHaveClass("theme-bloomberg");
  });

  it("applies a newly saved choice and prevents an older startup response undoing it", async () => {
    const old = deferred<ReturnType<typeof profile>>();
    vi.mocked(http.get).mockReturnValueOnce(old.promise);
    render(app("alice"));
    act(() => publishAppearance("alice", { theme: "apple", colorMode: "light" }));
    await act(async () => { old.resolve(profile()); });
    expect(document.documentElement).toHaveClass("theme-apple", "light");
    expect(readAppearance("alice")).toEqual({ theme: "apple", colorMode: "light" });
    act(() => publishAppearance("bob", { theme: "bloomberg", colorMode: "dark" }));
    expect(document.documentElement).toHaveClass("theme-apple");
  });

  it("retries after reconnect and refreshes when a suspended app becomes visible", async () => {
    vi.mocked(http.get).mockRejectedValueOnce(new Error("offline"));
    render(app("alice"));
    await act(async () => {});
    fireEvent(window, new Event("online"));
    await waitFor(() => expect(document.documentElement).toHaveClass("theme-swiss"));
    vi.mocked(http.get).mockResolvedValue(profile("apple", "light"));
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(document.documentElement).toHaveClass("theme-apple", "light"));
  });

  it("coalesces resume events while a request is pending and removes listeners on unmount", async () => {
    const pending = deferred<ReturnType<typeof profile>>();
    vi.mocked(http.get).mockReturnValue(pending.promise);
    const view = render(app("alice"));
    fireEvent.focus(window);
    fireEvent(window, new Event("online"));
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(http.get).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => { pending.resolve(profile()); });
    fireEvent.focus(window);
    expect(http.get).toHaveBeenCalledTimes(1);
    expect(document.documentElement).not.toHaveClass("theme-swiss");
  });

  it("saves through appearance settings and updates the app plus per-user cache", async () => {
    render(app("alice", true));
    fireEvent.click(await screen.findByRole("button", { name: /Apple Clean white/ }));
    fireEvent.click(screen.getByRole("button", { name: "Light" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply Theme" }));
    await screen.findByText("Applied!");
    expect(saveUserPreferences).toHaveBeenCalledWith({ theme: "apple", colorMode: "light" });
    expect(document.documentElement).toHaveClass("theme-apple", "light");
    expect(readAppearance("alice")).toEqual({ theme: "apple", colorMode: "light" });
  });

  it("does not apply or cache an unsuccessful settings save", async () => {
    vi.mocked(saveUserPreferences).mockRejectedValue(new Error("unavailable"));
    render(app("alice", true));
    fireEvent.click(await screen.findByRole("button", { name: /Apple Clean white/ }));
    fireEvent.click(screen.getByRole("button", { name: "Apply Theme" }));
    await waitFor(() => expect(saveUserPreferences).toHaveBeenCalledOnce());
    expect(document.documentElement).toHaveClass("theme-swiss");
    expect(readAppearance("alice").theme).toBe("swiss");
  });

  it("normalizes missing/invalid preferences and tolerates blocked storage", () => {
    expect(normalizeAppearance({ theme: "invalid", colorMode: "invalid" })).toEqual({ theme: "standard", colorMode: "system" });
    localStorage.setItem("gb-appearance:alice", "broken JSON");
    expect(readAppearance("alice").theme).toBe("standard");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("denied"); });
    expect(() => publishAppearance("alice", { theme: "swiss", colorMode: "dark" })).not.toThrow();
  });
});
