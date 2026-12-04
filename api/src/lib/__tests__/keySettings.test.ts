import { describe, expect, it } from "vitest";
import { keySettingsView, redactProfilePreferences, SAVED_KEY, validateKeySettings } from "../keySettings.js";
describe("write-only key settings", () => {
  it("returns presence sentinels and only allowed public settings", () => {
    expect(keySettingsView({ gemini: "secret", openrouter: "", gemini_free_tier: true, unexpected: "secret" }))
      .toEqual({ gemini: SAVED_KEY, gemini_free_tier: true });
  });
  it("redacts provider and legacy newsletter credentials without modifying the source", () => {
    const source = { api_keys: { xai: "secret" }, newsletter_config: { resend_api_key: "secret", inbound_email_domain: "example.com" } };
    expect(JSON.stringify(redactProfilePreferences(source))).not.toContain("secret");
    expect(source.api_keys.xai).toBe("secret");
  });
  it("allows saved/replacement/clear values but rejects unknown fields and types", () => {
    expect(() => validateKeySettings({ gemini: SAVED_KEY, xai: null, gemini_free_tier: true })).not.toThrow();
    expect(() => validateKeySettings({ gemini_free_tier: "", gemini_grounding_capable: null })).not.toThrow();
    expect(() => validateKeySettings({ gemini_free_tier: "false" })).toThrow();
    expect(() => validateKeySettings({ unexpected: "value" })).toThrow();
    expect(() => validateKeySettings({ gemini: { nested: "bad" } })).toThrow();
  });
});
