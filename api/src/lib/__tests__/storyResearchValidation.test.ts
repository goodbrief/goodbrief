import { describe, expect, it } from "vitest";
import { validateResearchResult } from "../storyResearch.js";
import { materializeStoryCitations } from "../storyEvidence.js";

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

describe("materializeStoryCitations + validateResearchResult citation normalisation", () => {
  const redirectUrl = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ-test-token";
  const articleId = "00000000-0000-4000-8000-000000000123";
  const richEvidence = [
    { id: "W1", title: "Official Filing", url: "https://official.example/report", text: "Reported figures" },
    { id: "W2", title: "Portal", url: "https://www.verified.example/update", text: "Portal notice" },
    { id: "W3", title: "reuters.example", url: redirectUrl, text: "Unresolved grounding source" },
    { id: "L1", title: "Saved Library Article", url: `https://reader.example.com/?article=${articleId}`, article_id: articleId, text: "Library body" },
  ];
  const base = {
    title: "Quarterly Update",
    understanding: "Verified via [Official](evidence:W1).",
    reason: "New official filing",
    material: true,
    complete: true,
    evidence_ids: ["W1", "W2", "W3", "L1"],
  };
  const run = (report: string, understanding = base.understanding, extraEvidence = richEvidence, evidenceIds = base.evidence_ids) =>
    validateResearchResult(
      materializeStoryCitations({ ...base, report, understanding, evidence_ids: evidenceIds }, extraEvidence),
      extraEvidence,
    );

  it("maps intended evidence:ID links (including grouped IDs)", () => {
    const out = run("See [Filing](evidence:W1) and [Combined](evidence:W1, evidence:W2).");
    expect(out.report).toBe(
      "See [Filing](https://official.example/report) and [Combined](https://official.example/report) [Combined — supporting source 2](https://www.verified.example/update).",
    );
  });

  it("maps raw URL identical to selected evidence", () => {
    const out = run("See [Official](https://official.example/report).");
    expect(out.report).toBe("See [Official](https://official.example/report).");
  });

  it("maps trailing slash differences to the stored canonical evidence URL", () => {
    const out = run("See [Official](https://official.example/report/).");
    expect(out.report).toBe("See [Official](https://official.example/report).");
  });

  it("maps http vs https, default ports, and URL fragments", () => {
    const out = run("See [Official](http://official.example:80/report#section-2) and [Portal](https://www.verified.example:443/update/#top).");
    expect(out.report).toBe("See [Official](https://official.example/report) and [Portal](https://www.verified.example/update).");
  });

  it("strips utm and common tracking parameters when matching evidence", () => {
    const out = run("See [Official](https://official.example/report?utm_source=newsletter&utm_medium=email&gclid=abc&fbclid=def&mc_cid=1&mc_eid=2).");
    expect(out.report).toBe("See [Official](https://official.example/report).");
  });

  it("matches evidence regardless of host case", () => {
    const out = run("See [Official](https://OFFICIAL.EXAMPLE/report).");
    expect(out.report).toBe("See [Official](https://official.example/report).");
  });

  it("maps a copied grounding redirect URL to the stored evidence item", () => {
    const out = run(`See [Wire](${redirectUrl}).`);
    expect(out.report).toBe(`See [Wire](${redirectUrl}).`);
  });

  it("maps a publisher URL to an unambiguous unresolved grounding-redirect source whose title is the publisher domain", () => {
    const out = run("See [Reuters report](https://www.reuters.example/markets/update-2026).");
    expect(out.report).toBe(`See [Reuters report](${redirectUrl}).`);

    // Ambiguous: two unresolved grounding items share the same publisher domain -> do not guess; drop to plain text.
    const dupEvidence = [
      ...richEvidence,
      { id: "W4", title: "www.reuters.example", url: `${redirectUrl}-2`, text: "Second unresolved source" },
    ];
    const ambiguous = run(
      "See [Official](evidence:W1) and [Ambiguous](https://reuters.example/other).",
      base.understanding,
      dupEvidence,
      ["W1", "W3", "W4"],
    );
    expect(ambiguous.report).toBe("See [Official](https://official.example/report) and Ambiguous.");
  });

  it("maps selected library app reader links and downgrades unmatched previous-report app links", () => {
    const otherId = "00000000-0000-4000-8000-000000000999";
    const out = run(
      `See [Library full](https://reader.example.com/?article=${articleId}#top), [Library rel](/?article=${articleId}), and [Previous report](https://reader.example.com/?article=${otherId}) plus [Old rel](/?article=${otherId}).`,
    );
    expect(out.report).toBe(
      `See [Library full](https://reader.example.com/?article=${articleId}), [Library rel](https://reader.example.com/?article=${articleId}), and Previous report plus Old rel.`,
    );
  });

  it("supports Markdown link titles consistently", () => {
    const out = run(
      `See [Double](https://official.example/report "Annual Filing"), [Single](https://official.example/report 'Annual'), and [Parens](https://official.example/report (Annual)).`,
    );
    expect(out.report).toBe(
      "See [Double](https://official.example/report), [Single](https://official.example/report), and [Parens](https://official.example/report).",
    );
  });

  it("supports angle-bracket destinations", () => {
    const out = run(`See [Angle](<https://official.example/report/> "Title") and [Unmatched](<https://unverified.example/nope>).`);
    expect(out.report).toBe("See [Angle](https://official.example/report) and Unmatched.");
  });

  it("neutralises bare www domain mentions in prose without failing the report", () => {
    const out = run("See [Official](evidence:W1); background was mentioned on www.unverified.example/blog and www.verified.example/update.");
    expect(out.report).toContain("[Official](https://official.example/report)");
    expect(out.report).toContain("unverified.example/blog");
    expect(out.report).not.toContain("www.unverified.example");
    expect(out.report).toContain("[verified.example/update](https://www.verified.example/update)");
  });

  it("neutralises bare unverified URLs in prose without failing the report", () => {
    const out = run("See [Official](evidence:W1); note https://unverified.example/post?x=1 and <https://unverified.example/angle>.");
    expect(out.report).toContain("[Official](https://official.example/report)");
    expect(out.report).not.toContain("https://unverified.example");
    expect(out.report).toContain("unverified.example/post?x=1");
    expect(out.report).toContain("unverified.example/angle");
  });

  it("maps verified reference-style definitions and downgrades unverified ones to plain labels", () => {
    const out = run(
      "See [Official][1] and [Rumor][2].\n\n[1]: https://official.example/report/?utm_source=ref\n[2]: https://unverified.example/rumor",
    );
    expect(out.report.trim()).toBe("See [Official](https://official.example/report) and Rumor.");
  });

  it("handles footnotes with verified URLs, unverified URLs, prose links, and single-word notes", () => {
    const verifiedFoot = run("Revenue rose[^1].\n\n[^1]: https://official.example/report/");
    expect(verifiedFoot.report.trim()).toBe("Revenue rose[^1](https://official.example/report).");

    const unverifiedFoot = run("Revenue rose[^1] per [Official](evidence:W1).\n\n[^1]: https://unverified.example/rumor");
    expect(unverifiedFoot.report.trim()).toBe("Revenue rose per [Official](https://official.example/report).");

    const proseFoot = run("Revenue rose[^1].\n\n[^1]: Confirmed in [Official](https://official.example/report?utm_source=x).");
    expect(proseFoot.report).toContain("[Official](https://official.example/report)");

    const singleWordFoot = run("Revenue rose[^1] per [Official](evidence:W1).\n\n[^1]: Unaudited");
    expect(singleWordFoot.report).toContain("^1: Unaudited");
    expect(singleWordFoot.report).not.toMatch(/\[\^1\]:\s*Unaudited/);
  });

  it("drops unknown or unselected evidence IDs to plain text labels and neutralises leftover evidence: text", () => {
    const out = run(
      "See [Official](evidence:W1), [Unknown](evidence:W99), [Unselected](evidence:W2), and leftover evidence:W99.",
      "Supporting evidence: confirmed via [Official](evidence:W1).",
      richEvidence,
      ["W1"],
    );
    expect(out.report).toBe("See [Official](https://official.example/report), Unknown, Unselected, and leftover W99.");
    expect(out.understanding).toBe("Supporting evidence — confirmed via [Official](https://official.example/report).");
  });

  it("converts javascript:, data:, vbscript:, and file: links to plain text", () => {
    const out = run(
      "See [Official](evidence:W1), [JS](javascript:alert(1)), [Data](data:text/html,<script>alert(1)</script>), [VB](vbscript:msgbox(1)), and [File](file:///etc/passwd).",
    );
    expect(out.report).toBe("See [Official](https://official.example/report), JS, Data, VB, and File.");
    expect(out.report).not.toMatch(/javascript:|data:|vbscript:|file:/i);
  });

  it("converts unmatched http(s) links to their plain text labels", () => {
    const out = run("See [Official](evidence:W1) and [External Blog](https://unverified.example/blog).");
    expect(out.report).toBe("See [Official](https://official.example/report) and External Blog.");
  });

  it("fails with missing_citation when a completed report with selected evidence ends up with no valid citation", () => {
    expect(() => run("See [Only Unmatched](https://unverified.example/blog) and [Unknown](evidence:W99)."))
      .toThrow("Research report needs inline source links");
  });

  it("still rejects raw HTML even after citation normalisation", () => {
    expect(() => run("See [Official](evidence:W1) <a href=\"https://official.example/report\">raw</a>"))
      .toThrow("Report contains disallowed HTML");
    expect(() => run("See [Official](evidence:W1) <script>alert(1)</script>"))
      .toThrow("Report contains disallowed HTML");
  });
});
