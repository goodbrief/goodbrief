import { describe, expect, it } from "vitest";
import {
  DEFAULT_AI_MODEL,
  DEFAULT_MODEL_PREFERENCES,
  getModelPreference,
} from "../aiModels.js";

describe("AI model defaults", () => {
  it("uses the current stable Flash model as the shared default", () => {
    expect(DEFAULT_AI_MODEL).toBe("gemini-3.8-flash");
    expect(DEFAULT_MODEL_PREFERENCES.digest).toBe("gemini-3.8-flash");
  });

  it("keeps the cheaper Top Stories default in the canonical catalog", () => {
    expect(DEFAULT_MODEL_PREFERENCES.story_clusters).toBe("gemini-3.1-flash-lite");
    expect(getModelPreference({}, "story_clusters")).toBe("gemini-3.1-flash-lite");
  });

  it("uses saved feature preferences before canonical defaults", () => {
    expect(getModelPreference({ model_preferences: { pdf_import: "vendor/pdf-model" } }, "pdf_import"))
      .toBe("vendor/pdf-model");
    expect(getModelPreference({}, "unknown_feature")).toBe(DEFAULT_AI_MODEL);
  });

});
