import { describe, expect, it } from "vitest";
import {
  appendRecapOutputLanguage,
  normalizeRecapOutputLanguage,
  publicRecapOutputLanguages,
  recapOutputLanguageInstruction,
} from "../recapLanguage.js";

describe("recap output language", () => {
  it("defaults missing and unsupported values to English", () => {
    expect(normalizeRecapOutputLanguage(undefined)).toBe("en");
    expect(normalizeRecapOutputLanguage("pl")).toBe("en");
  });

  it("normalizes supported regional BCP-47 tags", () => {
    expect(normalizeRecapOutputLanguage("de-CH")).toBe("de");
    expect(normalizeRecapOutputLanguage("PT_br")).toBe("pt");
  });

  it("appends a mandatory final instruction without changing the saved prompt", () => {
    const original = "My custom recap prompt.";
    const compiled = appendRecapOutputLanguage(original, "de");
    expect(original).toBe("My custom recap prompt.");
    expect(compiled).toContain(original);
    expect(compiled).toContain("Write the entire response in German.");
    expect(compiled.endsWith("Do not switch the surrounding prose to the source language.")).toBe(true);
  });

  it("exposes only supported codes and user-facing labels", () => {
    expect(publicRecapOutputLanguages()).toContainEqual({ code: "en", label: "English" });
    expect(recapOutputLanguageInstruction("fr")).toContain("response in French");
  });
});
