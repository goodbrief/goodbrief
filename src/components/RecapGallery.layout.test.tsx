import { beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
vi.mock("@/lib/http", () => ({ http: {} }));
vi.mock("@/lib/api", () => ({ assertDigestRunSucceeded: vi.fn() }));
vi.mock("@/lib/preferencesApi", () => ({ saveUserPreferences: vi.fn() }));
import { RecapGallery } from "./WhatsNew";

describe.skipIf(process.env.GITHUB_ACTIONS !== "true")("recap gallery real browser geometry", () => {
  let css: string, markup: string, chrome: string;
  beforeAll(async () => {
    chrome = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(existsSync)!;
    if (!chrome) throw new Error("CI's existing Chrome must run the gallery layout test");
    const image = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#ccc"/></svg>');
    markup = renderToStaticMarkup(<RecapGallery items={[{ url: image, caption: "Volkswagen T-Roc Hybrid", alt: "T-Roc exterior" }]} />);
    const config = createRequire(import.meta.url)("tailwindcss/loadConfig")(resolve("tailwind.config.ts"));
    const source = postcss.parse(readFileSync(resolve("src/index.css"), "utf8"));
    source.walkAtRules("import", rule => { rule.remove(); });
    css = (await postcss([tailwindcss({ ...config, content: [{ raw: markup, extension: "html" }] })]).process(source, { from: undefined })).css;
  }, 20000);
  it.each([[390, 760], [1280, 900]])("keeps photographs full-width without overflow at %sx%s", (width, height) => {
    const directory = mkdtempSync(join(tmpdir(), "goodbrief-recap-gallery-"));
    try {
      const file = join(directory, "fixture.html");
      writeFileSync(file, `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><main style="width:calc(100% - 32px);max-width:960px;margin:0 auto">${markup}</main><script>const parent=document.querySelector('main'),image=document.querySelector('img');document.body.setAttribute('data-measurement',encodeURIComponent(JSON.stringify({parent:parent.getBoundingClientRect().width,image:image.getBoundingClientRect().width,overflow:document.documentElement.scrollWidth>innerWidth,alt:image.alt})));</script></body></html>`);
      const result = spawnSync(process.execPath, [resolve("src/components/MarketWidget.layout.measure.mjs"),
        chrome, file, String(width), String(height)], { encoding: "utf8", timeout: 30000 });
      if (result.status !== 0) throw new Error(result.stderr || "Browser measurement failed");
      const encoded = result.stdout;
      expect(encoded).toBeTruthy();
      const geometry = JSON.parse(decodeURIComponent(encoded!));
      expect(Math.abs(geometry.image - geometry.parent)).toBeLessThan(2);
      expect(geometry.overflow).toBe(false); expect(geometry.alt).toBe("T-Roc exterior");
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 45000);
});
