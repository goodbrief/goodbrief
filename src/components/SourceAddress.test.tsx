import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import SourceAddress from "./SourceAddress";

const toast = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it.each([true, false])("keeps the address selectable and reports clipboard success or failure (%s)", async success => {
  const writeText = success ? vi.fn().mockResolvedValue(undefined) : vi.fn().mockRejectedValue(new Error());
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  render(<SourceAddress address="fixture@example.com" />);
  expect(screen.getByLabelText("Inbound address")).toHaveAttribute("readonly");
  fireEvent.click(screen.getByRole("button", { name: "Copy email address" }));
  expect(writeText).toHaveBeenCalledWith("fixture@example.com");
  await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
    title: success ? "Email address copied" : "Select the address to copy it manually",
  })));
});
