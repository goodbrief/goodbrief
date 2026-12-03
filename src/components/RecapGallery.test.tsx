import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/http", () => ({ http: {} }));
vi.mock("@/lib/api", () => ({ assertDigestRunSucceeded: vi.fn() }));
vi.mock("@/lib/preferencesApi", () => ({ saveUserPreferences: vi.fn() }));
import { RecapGallery, pickGalleryForLine } from "./WhatsNew";
afterEach(cleanup);
describe("Agent News photographs use the existing recap gallery", () => {
  it("selects photos by citation and renders full-width accessible images with captions", () => {
    const gallery = [{ url: "https://api-app.goodbrief.co/api/storage/cached-image/car.jpg", caption: "T-Roc Hybrid", alt: "Volkswagen T-Roc Hybrid exterior" }];
    const selected = pickGalleryForLine("- 🚗 **Volkswagen T-Roc Hybrid** [[7]]", [{ ref: 7, title: "Car", source: "NetCarShow on X", url: "https://x.com/NetCarShow/status/123", gallery }]);
    expect(selected).toEqual(gallery);
    render(<RecapGallery items={selected!} />);
    expect(screen.getByRole("img", { name: "Volkswagen T-Roc Hybrid exterior" })).toHaveClass("w-full", "h-auto");
    expect(screen.getByText("T-Roc Hybrid")).toBeInTheDocument();
  });
  it("keeps a portrait pair together and older caption-only refs readable", () => {
    const { container } = render(<RecapGallery items={[{ url: "/one.jpg", caption: "First car", portrait: true }, { url: "/two.jpg", caption: "Second car", portrait: true }]} />);
    expect(container.querySelector(".grid-cols-2")).not.toBeNull();
    expect(screen.getByRole("img", { name: "First car" })).toBeInTheDocument();
  });
});
