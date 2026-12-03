import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ModelSelect } from "./ModelSelect";
import { AVAILABLE_MODELS, DEFAULT_AI_MODEL } from "@/lib/preferencesApi";

vi.mock("@/lib/http", () => ({ http: {}, ApiError: class extends Error {} }));
vi.mock("@/lib/firebase-auth", () => ({ getIdToken: vi.fn() }));
vi.mock("@/lib/profileApi", () => ({ fetchProfile: vi.fn(), invalidateProfileReads: vi.fn() }));

afterEach(cleanup);

const gemini4 = ["hydrogen", "neon", "carbon", "argon"];

describe("shared Gemini model choices", () => {
  it.each(gemini4)("recognizes saved Gemini 4 %s without treating it as an OpenRouter slug", (name) => {
    const model = `gemini-4-${name}`;
    const onChange = vi.fn();
    render(<ModelSelect value={model} defaultModel={DEFAULT_AI_MODEL} onChange={onChange} />);
    expect(screen.getByRole("combobox")).toHaveValue(model);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(AVAILABLE_MODELS.filter(option => option.value === model)).toHaveLength(1);
  });

  it.each(gemini4)("selects Gemini 4 %s by its exact native API identifier", (name) => {
    const onChange = vi.fn();
    render(<ModelSelect value={DEFAULT_AI_MODEL} defaultModel={DEFAULT_AI_MODEL} onChange={onChange} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: `gemini-4-${name}` } });
    expect(onChange).toHaveBeenCalledExactlyOnceWith(`gemini-4-${name}`);
  });

  it("offers all four models for native YouTube analysis without admitting OpenRouter", () => {
    render(<ModelSelect value="gemini-4-hydrogen" defaultModel={DEFAULT_AI_MODEL} onChange={vi.fn()} featureId="youtube_summary" />);
    const values = screen.getAllByRole("option").map(option => (option as HTMLOptionElement).value);
    for (const name of gemini4) expect(values).toContain(`gemini-4-${name}`);
    expect(values.every(value => !value.includes("/"))).toBe(true);
    expect(values).not.toContain("__openrouter__");
  });

  it("does not migrate other users or change the application default", () => {
    const onChange = vi.fn();
    render(<ModelSelect value="" defaultModel={DEFAULT_AI_MODEL} onChange={onChange} />);
    expect(DEFAULT_AI_MODEL).toBe("gemini-3.8-flash");
    expect(screen.getByRole("combobox")).toHaveValue(DEFAULT_AI_MODEL);
    expect(onChange).not.toHaveBeenCalled();
  });
});
