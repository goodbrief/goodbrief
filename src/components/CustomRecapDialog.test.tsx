import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CustomRecapDialog, { recapSourceTypes } from "./CustomRecapDialog";
afterEach(cleanup);
describe("One-off recap composer", () => {
  it("omits optional overrides by default and closes only after success", async () => {
    const generate = vi.fn().mockResolvedValue(true), close = vi.fn();
    render(<CustomRecapDialog open onOpenChange={close} generating={false} onGenerate={generate}/>);
    fireEvent.click(screen.getByRole("button", {name:"Generate custom recap"}));
    await waitFor(() => expect(close).toHaveBeenCalledWith(false));
    expect(generate).toHaveBeenCalledWith({customPrompt: expect.any(String)});
  });
  it("sends the chosen period and source types, preserving the draft on failure", async () => {
    const generate = vi.fn().mockResolvedValue(false), close = vi.fn();
    render(<CustomRecapDialog open onOpenChange={close} generating={false} onGenerate={generate}/>);
    fireEvent.change(screen.getByRole("textbox"), {target:{value:"Swiss technology"}});
    fireEvent.change(screen.getByRole("combobox"), {target:{value:"48"}});
    fireEvent.click(screen.getByLabelText(/Choose source types/));
    for (const [id,label] of recapSourceTypes) if (id !== "newsletter") fireEvent.click(screen.getByLabelText(label));
    fireEvent.click(screen.getByRole("button", {name:"Generate custom recap"}));
    await waitFor(() => expect(generate).toHaveBeenCalledWith({customPrompt:"Swiss technology",lookbackHours:48,sourceTypes:["newsletter"]}));
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox")).toHaveValue("Swiss technology");
    fireEvent.click(screen.getByLabelText("Newsletters"));
    expect(screen.getByRole("button",{name:"Generate custom recap"})).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Choose at least one");
  });
  it("prevents edits or dismissal while generation is active", () => {
    const close=vi.fn();
    render(<CustomRecapDialog open onOpenChange={close} generating onGenerate={vi.fn()}/>);
    expect(screen.getByRole("textbox")).toBeDisabled();
    expect(screen.getByRole("button",{name:"Cancel"})).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("dialog"), {key:"Escape"});
    expect(close).not.toHaveBeenCalled();
  });
});
