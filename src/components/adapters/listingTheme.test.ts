import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";

it("uses shared theme classes for listing controls and charts", () => {
  const files = readdirSync("src/components/adapters").filter(f => /^Listing.*\.tsx$/.test(f));
  for (const name of [...files, "../ui/series-chart.tsx"]) {
    expect(readFileSync("src/components/adapters/" + name, "utf8"), name)
      .not.toMatch(/style\s*=\s*\{|#[\da-f]{3,8}\b|(?:rgb|hsl)a?\(|\[(?:#|[\d.]+px)/i);
  }
});
