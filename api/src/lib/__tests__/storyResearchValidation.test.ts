import { describe, expect, it } from "vitest";
import { validateResearchResult } from "../storyResearch.js";

const evidence = [
  { id: "W1", title: "Official Filing", url: "https://official.example/report", text: "Reported figures" },
  { id: "W2", title: "Portal", url: "https://www.verified.example/update", text: "Portal notice" },
];

const validBase = {
  title: "Quarterly Update",
  report: "Revenue rose ([Official Filing](https://official.example/report)) while costs remained < 5% and > 2% (<$10M).",
  understanding: "Baseline verified via [Official Filing](https://official.example/report).",
  reason: "New official filing",
  material: true,
  complete: true,
  evidence_ids: ["W1", "W2"],
};

describe("validateResearchResult link and HTML hardening", () => {
  it("accepts verified inline links, verified autolinks, verified bare URLs, and normal comparison prose", () => {
    expect(validateResearchResult(validBase, evidence)).toEqual(validBase);
    expect(validateResearchResult({
      ...validBase,
      report: "See [Official](https://official.example/report), <https://official.example/report>, https://official.example/report., and www.verified.example/update.",
      understanding: "Also tracked via [Portal][p]\n\n[p]: https://www.verified.example/update",
    }, evidence)).toBeTruthy();
  });

  it.each([
    ["unverified inline link", "See [Official](https://official.example/report) and [Other](https://unverified.example/phish)"],
    ["unverified inline image", "See [Official](https://official.example/report) ![chart](https://unverified.example/pixel.png)"],
    ["inline link with title", "See [Official](https://official.example/report \"title\")"],
    ["inline link with angle destination", "See [Official](https://official.example/report) [x](<https://unverified.example>)"],
    ["unverified reference-style definition", "See [Official](https://official.example/report) and [notice][1]\n\n[1]: https://unverified.example/phish"],
    ["angle-bracket reference definition", "See [Official](https://official.example/report) and [notice][1]\n\n[1]: <https://unverified.example/phish>"],
    ["multiline reference definition", "See [Official](https://official.example/report) and [notice][1]\n\n[1]:\n  https://unverified.example/phish"],
    ["blockquote reference definition", "See [Official](https://official.example/report)\n> [1]: https://unverified.example/phish"],
    ["reference definition with quoted title", "See [Official](https://official.example/report)\n[1]: https://unverified.example/phish \"Official\""],
    ["javascript reference definition", "See [Official](https://official.example/report)\n[1]: javascript:alert(1)"],
    ["unverified angle-bracket autolink", "See [Official](https://official.example/report) and <https://unverified.example/phish>"],
    ["non-http angle-bracket autolink", "See [Official](https://official.example/report) and <mailto:ops@unverified.example>"],
    ["email angle-bracket autolink", "See [Official](https://official.example/report) and <ops@unverified.example>"],
    ["unverified bare URL", "See [Official](https://official.example/report) and https://unverified.example/phish."],
    ["bare URL with appended parens", "See [Official](https://official.example/report) and https://official.example/report(extra)"],
    ["unverified GFM www autolink", "See [Official](https://official.example/report) and www.unverified.example/phish"],
    ["unverified URL inside link label", "See [https://unverified.example/phish](https://official.example/report)"],
  ])("rejects %s in report and understanding", (_label, bad) => {
    expect(() => validateResearchResult({ ...validBase, report: bad }, evidence)).toThrow("Report contains an unverified source link");
    expect(() => validateResearchResult({ ...validBase, understanding: bad }, evidence)).toThrow("Report contains an unverified source link");
  });

  it.each([
    ["raw HTML anchor to unverified host", "See [Official](https://official.example/report) <a href=\"https://unverified.example\">notice</a>"],
    ["raw HTML anchor to verified host", "See [Official](https://official.example/report) <a href=\"https://official.example/report\">notice</a>"],
    ["slash-delimited HTML anchor", "See [Official](https://official.example/report) <a/href=\"https://unverified.example\">notice</a>"],
    ["raw HTML image to unverified host", "See [Official](https://official.example/report) <img src=\"https://unverified.example/pixel.png\">"],
    ["raw HTML image to verified host", "See [Official](https://official.example/report) <img src=\"https://official.example/report\">"],
    ["raw HTML script tag", "See [Official](https://official.example/report) <script>alert(1)</script>"],
    ["raw HTML hidden div", "See [Official](https://official.example/report) <div style=\"display:none\">hidden</div>"],
    ["raw HTML comment", "See [Official](https://official.example/report) <!-- hidden note -->"],
  ])("rejects %s in report and understanding", (_label, bad) => {
    expect(() => validateResearchResult({ ...validBase, report: bad }, evidence)).toThrow("Report contains disallowed HTML");
    expect(() => validateResearchResult({ ...validBase, understanding: bad }, evidence)).toThrow("Report contains disallowed HTML");
  });
});
