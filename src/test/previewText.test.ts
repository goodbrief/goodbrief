import { describe, it, expect } from "vitest";
import { cleanExcerpt, plainExcerpt } from "../lib/feedUtils";

describe("article previews in browser (shared extraction)", () => {
  it("truncates note previews without splitting emoji or interpreting markup", () => {
    expect(plainExcerpt("A🚀B", 2)).toBe("A🚀…");
    expect(plainExcerpt("Use <AI>\n&copy; literally")).toBe("Use <AI> &copy; literally");
  });
  it("removes metadata and hidden text, retains visible numbers", () => {
    expect(cleanExcerpt('<title>Title</title><!--[if mso]><o:PixelsPerInch>96</o:PixelsPerInch><![endif]--><div hidden>Hidden</div><p>96 companies</p><p>Next</p>')).toBe("96 companies Next");
  });
  it("decodes emoji and named entities without removing emoji joiners", () => {
    expect(cleanExcerpt('&#128640; &euro; &mdash; 👨‍👩‍👧‍👦')).toBe("🚀 € — 👨‍👩‍👧‍👦");
  });
  it("preserves normal previews across plain-text source types", () => {
    for (const text of ["YouTube description", "X news — 96% growth", "PDF issue brief", "3 markets — total vol $96", "Example newsletter: 4 rooms", "YC: Factory prices", "2 < 3", "A note"]) {
      expect(cleanExcerpt(text)).toBe(text);
    }
  });
  it("does not mistake plain-text source code or placeholders for HTML", () => {
    for (const type of ["youtube", "x", "notes", "publication", "polymarket"]) {
      expect(cleanExcerpt("Use <AI> &copy; literally", type)).toBe("Use <AI> &copy; literally");
    }
  });
});
