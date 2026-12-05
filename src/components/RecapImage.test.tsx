import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecapImage } from "./RecapImage";

const getBlob = vi.hoisted(() => vi.fn());
vi.mock("@/lib/http", () => ({ http: { getBlob } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

const path = "/api/articles/00000000-0000-4000-8000-000000000001/attachments/00000000-0000-4000-8000-000000000002/recap-image";

describe("private recap photos", () => {
  it("uses the authenticated client for exact local paths and releases the object URL on close", async () => {
    const revoke = vi.fn();
    vi.stubGlobal("URL", { createObjectURL: () => "blob:sample", revokeObjectURL: revoke });
    getBlob.mockResolvedValue(new Blob(["sample"]));
    const view = render(<RecapImage src={path} alt="Sample image" caption="Sample caption" />);
    expect(await screen.findByRole("img")).toHaveAttribute("src", "blob:sample");
    expect(getBlob).toHaveBeenCalledWith(path, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(screen.getByText("Sample caption")).toBeInTheDocument();
    view.rerender(<RecapImage src={"https://example.test" + path} alt="Public image" />);
    expect(screen.getByRole("img")).toHaveAttribute("src", "https://example.test" + path);
    expect(getBlob).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:sample");
    getBlob.mockRejectedValueOnce(new Error("File removed"));
    await act(async () => { view.rerender(<RecapImage src={path} alt="Removed" caption="Removed caption" />); });
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText("Removed caption")).toBeNull();
  });

  it("omits the image and caption after an inaccessible attachment", async () => {
    getBlob.mockRejectedValue(new Error("File not found"));
    await act(async () => { render(<RecapImage src={path} alt="Sample" caption="Missing caption" />); });
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText("Missing caption")).toBeNull();
  });
});
