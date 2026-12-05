import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRouteProvider, useRouteField } from "@/hooks/useAppRoute";
import RecapSectionsLink from "./RecapSectionsLink";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/http", () => ({ http: { get } }));

function Location() {
  const [panel] = useRouteField("panel");
  const location = useLocation();
  return panel === "ai" ? <RecapSectionsLink /> : <output>{location.search}</output>;
}

function open() {
  return render(<MemoryRouter initialEntries={["/?panel=ai&view=unread"]}>
    <AppRouteProvider><Location /></AppRouteProvider>
  </MemoryRouter>);
}

beforeEach(() => { get.mockReset(); });
afterEach(cleanup);

describe("AI Settings recap section link", () => {
  it("shows the edition states and opens the workspace section with reading context intact", async () => {
    get.mockResolvedValue([
      { id: "edition-a", label: "Morning briefing", enabled: true },
      { id: "edition-b", label: "Weekend briefing", enabled: false },
    ]);
    open();
    const link = screen.getByRole("link", { name: "Sections moved to Settings > Recap sections" });
    expect(link).toHaveAttribute("href", "?panel=recap-sections");
    expect(await screen.findByText(/Morning briefing.*enabled/i)).toHaveTextContent(/Weekend briefing.*paused/i);
    expect(get).toHaveBeenCalledWith("/api/recap-modules/editions");
    fireEvent.click(link);
    const params = new URLSearchParams((await screen.findByRole("status")).textContent ?? "");
    expect(params.get("panel")).toBe("recap-sections");
    expect(params.get("view")).toBe("unread");
  });

  it("explains the legacy controls when the owner has no editions", async () => {
    get.mockResolvedValue([]);
    open();
    expect(await screen.findByText(/use the settings below/i)).toBeInTheDocument();
  });

  it("keeps the link available when the edition list fails", async () => {
    get.mockRejectedValue(new Error("unavailable"));
    open();
    expect(await screen.findByText(/status is unavailable/i)).toBeInTheDocument();
    expect(screen.getByRole("link")).toBeInTheDocument();
    expect(screen.queryByText(/use the settings below/i)).toBeNull();
  });
});
