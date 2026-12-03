import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/lib/firebase-auth", () => ({ getIdToken: async () => "test-token" }));
vi.mock("@/lib/http", () => ({ http: { get: async () => ({ count: 0 }) } }));
vi.mock("./LlmUsagePanel", () => ({ default: () => null }));
import AdminErrorDashboard from "./AdminErrorDashboard";
const stats = (count = 3) => new Response(JSON.stringify({ errorStats: { api: { error: count } }, criticalCount: count, userCount: 3, feedCount: 215, articleCount: 100 }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("action=stats") ? stats() : new Response('{"logs":[]}')));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe("admin dashboard period accuracy", () => {
  it("sends the same period for logs and stats and labels historical entries", async () => {
    render(<AdminErrorDashboard open onClose={vi.fn()} />);
    expect(await screen.findByText("3 historical priority log entries in the last 24 hours")).toBeTruthy();
    const calls = vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url), "https://example.test"));
    expect(calls[0].searchParams.get("since")).toBe(calls[1].searchParams.get("since"));
    expect(screen.getByText(/historical entries, not a count of unresolved problems/)).toBeTruthy();
    fireEvent.change(screen.getByDisplayValue("Last 24h"), { target: { value: "all" } });
    expect(await screen.findByText("3 historical priority log entries across all time")).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.slice(-2).every(([url]) => String(url).includes("since=all"))).toBe(true);
  });
  it("ignores a slow old response after changing period", async () => {
    let release!: (value: Response) => void;
    const old = new Promise<Response>(resolve => { release = resolve; });
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (!String(url).includes("action=stats")) return new Response('{"logs":[]}');
      return String(url).includes("since=all") ? stats(1) : old;
    });
    render(<AdminErrorDashboard open onClose={vi.fn()} />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByDisplayValue("Last 24h"), { target: { value: "all" } });
    expect(await screen.findByText("1 historical priority log entry across all time")).toBeTruthy();
    await act(async () => release(stats(99)));
    expect(screen.queryByText(/99 critical/)).toBeNull();
    expect(screen.getByText("1 historical priority log entry across all time")).toBeTruthy();
  });
});
