import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import postcss, { type Rule, type AtRule } from "postcss";

const css = postcss.parse(readFileSync(resolve(process.cwd(), "src/index.css"), "utf8"));
function rule(selector: string): Rule {
  let found: Rule | undefined;
  css.walkRules(r => { if (r.selectors.includes(selector)) found = r; });
  if (!found) throw new Error(`Missing rule: ${selector}`);
  return found;
}
function declarations(selector: string): Record<string, string> {
  const result: Record<string, string> = {};
  rule(selector).walkDecls(d => { result[d.prop] = d.value; });
  return result;
}
const remPx = (value: string) => parseFloat(value) * 16;

describe("compact installed-iPhone header", () => {
  it("scopes every override to narrow portrait standalone WebKit", () => {
    css.walkRules(r => {
      if (!r.selector.includes(".gb-main-header")) return;
      const media = r.parent as AtRule;
      expect(media.name).toBe("media");
      expect(media.params).toBe("(display-mode: standalone) and (max-width: 767px) and (orientation: portrait)");
      const support = media.parent as AtRule;
      expect(support.name).toBe("supports");
      expect(support.params).toBe("(-webkit-touch-callout: none)");
    });
  });
  it("reserves 16px clear space without increasing the 56px toolbar budget", () => {
    const header = declarations(".gb-main-header");
    const button = declarations(".gb-main-header > button");
    expect(header["padding-top"]).toBe("calc(env(safe-area-inset-top, 0px) + 1rem)");
    expect(header["padding-bottom"]).toBe("0");
    expect(16 + remPx(button.height) + Number(header["padding-bottom"])).toBe(56);
    expect(button.width).toBe("2.5rem");
    expect(button.padding).toBe("0");
    // Title line begins 26px below the safe inset (was 14px).
    expect(16 + (remPx(button.height) - remPx(declarations(".gb-main-header > h2")["line-height"])) / 2).toBe(26);
  });
  it("keeps a solid theme-aware backing and leaves the system safe area intact", () => {
    const header = declarations(".gb-main-header");
    expect(header["background-color"]).toBe("hsl(var(--background))");
    expect(header["backdrop-filter"]).toBe("none");
    expect(header["-webkit-backdrop-filter"]).toBe("none");
    expect(header["padding-left"]).toContain("safe-area-inset-left");
    expect(header["padding-right"]).toContain("safe-area-inset-right");
  });
  it("wires the scoped classes and preserves the normal browser layout", () => {
    const index = readFileSync(resolve(process.cwd(), "src/pages/Index.tsx"), "utf8");
    expect(index).toContain('className="gb-main-header flex items-center');
    expect(index).toContain("pb-3 pt-[calc(0.75rem_+_env(safe-area-inset-top,0px))]");
    expect(index).toContain('className="gb-main-header-actions flex items-center');
    expect(index).toContain('aria-label={sidebarOpen ? "Close navigation" : "Open navigation"}');
  });
});
