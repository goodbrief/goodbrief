import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ get: vi.fn(), reconcile: vi.fn(), toast: vi.fn(), setRoute: vi.fn() }));
vi.mock("@/lib/http", () => ({ http: { get: mocks.get } }));
vi.mock("@/lib/recapAudio", () => ({ reconcileRecapAudio: mocks.reconcile }));
vi.mock("@/lib/firebase-auth", () => ({ getIdToken: vi.fn(async () => null) }));
vi.mock("@/lib/preferencesApi", () => ({ saveUserPreferences: vi.fn(async () => undefined) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/hooks/useAppRoute", () => ({ useRouteField: (field: string) => [field === "recapKind" ? "all" : null, mocks.setRoute] }));
import WhatsNew from "./WhatsNew";

const row = { id: "recap", digest_type: "evening", content: '{"text":"Briefing","refs":[]}',
  created_at: "2026-10-23T17:00:00Z", period_start: "2026-10-23T07:00:00Z", period_end: "2026-10-23T17:00:00Z", article_count: 5 };
describe("recap audio UI lifecycle", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.get.mockResolvedValue([row]);
    mocks.reconcile.mockResolvedValue({ state: "ready", audioUrl: "saved.wav" });
  });
  afterEach(cleanup);
  it("shows recovered success, not a failure toast", async () => {
    render(<WhatsNew />);
    fireEvent.click(await screen.findByRole("button", { name: "Generate podcast episode" }));
    expect(await screen.findByText("Episode in your podcast feed")).toBeInTheDocument();
    expect(mocks.reconcile).toHaveBeenCalledWith("recap", expect.objectContaining({ start: true }));
    expect(mocks.toast.mock.calls.some(([toast]) => toast.variant === "destructive")).toBe(false);
  });
  it("reopening active generation checks status without generating again", async () => {
    mocks.get.mockResolvedValue([{ ...row, audio_generation_in_progress: true }]);
    render(<WhatsNew />);
    expect(await screen.findByText("Episode in your podcast feed")).toBeInTheDocument();
    expect(mocks.reconcile).toHaveBeenCalledTimes(1);
    expect(mocks.reconcile).toHaveBeenCalledWith("recap", expect.objectContaining({ start: false }));
  });
  it("offers a read-only check after uncertainty", async () => {
    mocks.reconcile.mockResolvedValueOnce({ state: "unconfirmed" });
    render(<WhatsNew />);
    fireEvent.click(await screen.findByRole("button", { name: "Generate podcast episode" }));
    fireEvent.click(await screen.findByRole("button", { name: "Check audio status" }));
    expect(await screen.findByText("Episode in your podcast feed")).toBeInTheDocument();
    expect(mocks.reconcile.mock.calls.map(([, options]) => options.start)).toEqual([true, false]);
  });
  it("does not start work for already saved audio", async () => {
    mocks.get.mockResolvedValue([{ ...row, audio_url: "saved.wav" }]);
    render(<WhatsNew />);
    expect(await screen.findByText("Episode in your podcast feed")).toBeInTheDocument();
    expect(mocks.reconcile).not.toHaveBeenCalled();
  });
  it("cancels observation on unmount and ignores late success", async () => {
    let finish!: (value: import("@/lib/recapAudio").RecapAudioOutcome) => void;
    mocks.reconcile.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const view = render(<WhatsNew />);
    fireEvent.click(await screen.findByRole("button", { name: "Generate podcast episode" }));
    await waitFor(() => expect(mocks.reconcile).toHaveBeenCalledTimes(1));
    const signal = mocks.reconcile.mock.calls[0][1].signal;
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => finish({ state: "ready", audioUrl: "saved.wav" }));
    expect(mocks.toast).toHaveBeenCalledTimes(1); // Initial progress only.
  });
});
