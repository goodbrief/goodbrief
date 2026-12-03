import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AudioSettings } from "./AudioSettings";
import { http } from "@/lib/http";

vi.mock("@/lib/http", () => ({ http: { get: vi.fn(), post: vi.fn() } }));
const value = { provider: "xai" as const, voice: "ara" };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(http.get).mockResolvedValue({ token: "existing-feed" });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Audio recap settings", () => {
  it("groups narration and subscription without changing settings or rotating the feed", async () => {
    const onChange = vi.fn(), onOpenKeys = vi.fn();
    render(<AudioSettings value={value} onChange={onChange} onOpenKeys={onOpenKeys} />);
    expect(await screen.findByLabelText("Private podcast subscription URL")).toHaveValue(`${window.location.origin}/api/podcast/existing-feed`);
    expect(screen.getByLabelText("Voice ID")).toHaveValue("ara");
    expect(screen.getByText(/anyone with the link/)).toBeInTheDocument();
    expect(http.get).toHaveBeenCalledWith("/api/podcast/token");
    expect(http.post).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Manage API keys" }));
    expect(onOpenKeys).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByLabelText("Voice ID"), { target: { value: "eve" } });
    expect(onChange).toHaveBeenCalledWith({ ...value, voice: "eve" });
  });

  it("copies the existing feed URL and reports clipboard failure", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<AudioSettings value={value} onChange={vi.fn()} onOpenKeys={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Copy feed URL" }));
    await screen.findByRole("button", { name: "Feed URL copied" });
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/api/podcast/existing-feed`);
    writeText.mockRejectedValueOnce(new Error("Clipboard denied"));
    fireEvent.click(screen.getByRole("button", { name: "Feed URL copied" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("copy it manually");
    expect(http.post).not.toHaveBeenCalled();
  });

  it("requires confirmation before invalidating an existing subscription", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<AudioSettings value={value} onChange={vi.fn()} onOpenKeys={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Regenerate feed URL" }));
    expect(http.post).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    vi.mocked(http.post).mockResolvedValue({ token: "replacement-feed" });
    fireEvent.click(screen.getByRole("button", { name: "Regenerate feed URL" }));
    await waitFor(() => expect(screen.getByLabelText("Private podcast subscription URL")).toHaveValue(`${window.location.origin}/api/podcast/replacement-feed`));
    expect(http.post).toHaveBeenCalledExactlyOnceWith("/api/podcast/generate-token");
  });

  it("leaves an existing URL in place when regeneration fails", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(http.post).mockRejectedValue(new Error("Unavailable"));
    render(<AudioSettings value={value} onChange={vi.fn()} onOpenKeys={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Regenerate feed URL" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not create your feed URL");
    expect(screen.getByLabelText("Private podcast subscription URL")).toHaveValue(`${window.location.origin}/api/podcast/existing-feed`);
  });

  it("does not mistake a failed read for a missing feed; supports retry", async () => {
    vi.mocked(http.get).mockRejectedValueOnce(new Error("Network unavailable"));
    render(<AudioSettings value={value} onChange={vi.fn()} onOpenKeys={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load your audio feed");
    expect(screen.queryByText("Create private feed URL")).toBeNull();
    expect(http.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByLabelText("Private podcast subscription URL");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("creates a missing feed only on request, not when settings opens", async () => {
    vi.mocked(http.get).mockResolvedValue({ token: null });
    vi.mocked(http.post).mockResolvedValue({ token: "new-feed" });
    render(<AudioSettings value={value} onChange={vi.fn()} onOpenKeys={vi.fn()} />);
    const create = await screen.findByRole("button", { name: "Create private feed URL" });
    expect(http.post).not.toHaveBeenCalled();
    fireEvent.click(create);
    expect(await screen.findByLabelText("Private podcast subscription URL")).toHaveValue(`${window.location.origin}/api/podcast/new-feed`);
  });
});
