import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
describe("modal implementation inventory", () => {
  it("does not leave full-screen custom overlays outside the shared modal layer", () => {
    const root=resolve("src/components");
    const exceptions=new Set(["SearchResultsView.tsx", "settings/SettingsSurface.tsx", "ui/modal.tsx", "ui/dialog.tsx", "ui/alert-dialog.tsx", "ui/sheet.tsx", "ui/drawer.tsx"]);
    for(const file of readdirSync(root,{recursive:true}).filter((file):file is string=>typeof file==='string'&&file.endsWith('.tsx')&&!file.includes('.test.'))){
      const source=readFileSync(resolve(root,file),'utf8');
      if(/fixed\s+inset-0/.test(source)&&!exceptions.has(file)) expect(source,`${file} must use the common modal implementation`).toContain('<Modal ');
      if(source.includes('className={surface.outer}')) expect(source,`${file} must preserve page presentation`).toContain('enabled={!surface.embedded}');
    }
  });
});
