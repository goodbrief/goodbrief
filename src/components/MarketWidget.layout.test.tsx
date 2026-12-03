// Real layout checks run on the existing Chrome in credential-free GitHub CI.
// No browser package/download or local application build is needed.
//
// Chrome 157's --window-size does not set the layout viewport: a requested
// 390x640 window is measured as 500x497. The deploy failure was the other half
// of that path: Chrome exited 0, but --dump-dom stdout had no measurement
// attribute. Device metrics over the DevTools pipe set the requested viewport
// and read the attribute directly.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
vi.mock("@/lib/http", () => ({ http: {} }));
vi.mock("@/lib/preferencesApi", () => ({}));
vi.mock("@/lib/api", () => ({}));
// Geometry fixture only; shared modal focus/Escape behavior is tested separately.
vi.mock("@/components/ui/modal", () => ({ Modal: ({ children }: React.PropsWithChildren) => children }));
import { TickerEditor } from "./MarketWidget";

function directBrowser(command: string) {
  const resolved = realpathSync(command);
  for (const name of ["chrome", "chromium"]) {
    const sibling = join(dirname(resolved), name);
    if (sibling !== resolved && existsSync(sibling)) return sibling;
  }
  return resolved;
}

function readMeasurement(browser: string, file: string, width: number, height: number) {
  // The helper owns Chrome and its DevTools pipes for this fixture.
  const result = spawnSync(process.execPath, [resolve("src/components/MarketWidget.layout.measure.mjs"),
    browser, file, String(width), String(height)], { encoding: "utf8", timeout: 30_000 });
  if (result.status !== 0 || !result.stdout) {
    throw new Error(result.stderr || result.error?.message || "Browser must report actual layout measurements");
  }
  return JSON.parse(decodeURIComponent(result.stdout));
}

describe.skipIf(process.env.GITHUB_ACTIONS !== "true")("watchlist browser layout", () => {
  let css: string;
  let markup: string;
  let chrome: string;
  beforeAll(async () => {
    const installed = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(existsSync);
    if (!installed) throw new Error("CI's existing Chrome is required for the layout regression; do not silently skip it.");
    chrome = directBrowser(installed);
    const tickers = Array.from({ length: 12 }, (_, i) => ({ symbol: `TEST${i}`, label: `Watchlist item ${i}`, type: "stock",
      ...(i === 5 ? { offHoursMode: "custom" as const, futuresSymbol: "ES=F" } : {}) }));
    markup = renderToStaticMarkup(<TickerEditor tickers={tickers} showMinMax feeds={[]} automaticSources={{}}
      onChange={async () => {}} onClose={() => {}} />);
    const loadConfig = createRequire(import.meta.url)("tailwindcss/loadConfig");
    const config = loadConfig(resolve("tailwind.config.ts"));
    // Use the real app stylesheet/config; strip only the network font import.
    const source = postcss.parse(readFileSync(resolve("src/index.css"), "utf8"));
    source.walkAtRules("import", rule => { rule.remove(); });
    css = (await postcss([tailwindcss({ ...config, content: [{ raw: markup, extension: "html" }] })]).process(source, { from: undefined })).css;
  }, 20_000);

  it.each([[390, 640], [1280, 800], [667, 360]])("contains scrolling and keeps footer visible at %sx%s", async (width, height) => {
    const dir = mkdtempSync(join(tmpdir(), "goodbrief-watchlist-layout-"));
    try {
      const file = join(dir, "fixture.html");
      // Trusted, generated static fixture only; isolated temporary browser profile,
      // no user browsing/credentials, downloads or remote fonts in the CI runner.
      writeFileSync(file, `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body>${markup}<script>
        const panel = document.querySelector('[data-testid="watchlist-panel"]');
        const scroll = document.querySelector('[data-testid="watchlist-scroll-region"]');
        const footer = document.querySelector('[data-testid="watchlist-footer"]');
        const rect = el => {const r=el.getBoundingClientRect(); return {top:r.top,bottom:r.bottom,height:r.height};};
        const result = {viewport:innerHeight,panel:rect(panel),scroll:rect(scroll),footer:rect(footer),
          overflow:getComputedStyle(scroll).overflowY,clip:getComputedStyle(panel).overflowY,
          scrollHeight:scroll.scrollHeight,clientHeight:scroll.clientHeight};
        scroll.scrollTop=scroll.scrollHeight;
        result.scrolled=scroll.scrollTop; result.footerAfter=rect(footer);
        document.body.setAttribute('data-measurement',encodeURIComponent(JSON.stringify(result)));
      </script></body></html>`);
      const m = readMeasurement(chrome, file, width, height);
      expect(m.viewport).toBe(height);
      expect(m.panel.height).toBeLessThanOrEqual(m.viewport * 0.85 + 1);
      expect(m.panel.top).toBeGreaterThanOrEqual(-1);
      expect(m.panel.bottom).toBeLessThanOrEqual(m.viewport + 1);
      expect(m.clip).toBe("hidden"); expect(m.overflow).toBe("auto");
      expect(m.clientHeight).toBeGreaterThan(0);
      expect(m.scrollHeight).toBeGreaterThan(m.clientHeight);
      expect(m.scroll.bottom).toBeLessThanOrEqual(m.footer.top + 1);
      expect(m.footer.bottom).toBeLessThanOrEqual(m.panel.bottom + 1);
      expect(m.scrolled).toBeGreaterThan(0);
      expect(m.footerAfter).toEqual(m.footer);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 45_000);
});
