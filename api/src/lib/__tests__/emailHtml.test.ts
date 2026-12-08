import { describe, expect, it } from "vitest";
import { sanitizeEmailHtml, stripHiddenHtml } from "../emailHtml.js";

describe("sanitizeEmailHtml", () => {
  it("removes hidden elements, non-content tags, comments, and invisible Unicode while keeping visible content", async () => {
    const html = [
      "<!-- hidden comment -->",
      "<style>.secret { display: none; } .zero { opacity: 0; } @media (max-width: 600px) { p { display: none; } }</style>",
      '<div class="secret">CSS hidden text</div>',
      '<div class="zero">CSS opacity zero</div>',
      '<div style="display:none">Display none</div>',
      '<div style="display: /*comment*/ none !important">Commented display none</div>',
      '<span style="visibility:hidden">Visibility hidden</span>',
      '<p style="font-size:0">Font size zero</p>',
      '<p style="font-size: 0px">Font size 0px</p>',
      '<div style="opacity:0">Opacity zero</div>',
      '<div style="opacity: 0.0">Opacity zero decimal</div>',
      '<div style="width:0;height:0;overflow:hidden">Zero box</div>',
      '<div style="max-height:0;overflow:hidden">Max height zero</div>',
      '<div style="clip:rect(0, 0, 0, 0)">Clip rect zero</div>',
      '<div style="clip-path:inset(100%)">Clip path hidden</div>',
      "<div hidden>Hidden attribute</div>",
      '<span aria-hidden="true">Aria hidden</span>',
      "<template><p>Template hidden</p></template>",
      "<noscript><p>Noscript hidden</p></noscript>",
      "<script>alert(1)</script>",
      `<p>Visible\u200B\u200D\u200E\u200F\u2060\u2064\u3164\uFEFF\uFFA0\u202A\u202E\u2066\u2069\u{E0001}\u{E0061}\u{E007F} می\u200Cخواهم 👨‍👩‍👧‍👦</p>`,
      '<p><a href="https://example.com/story">Read more</a></p>',
    ].join("");

    const clean = await sanitizeEmailHtml(html);

    expect(clean).toContain("<p>Visible می\u200Cخواهم 👨‍👩‍👧‍👦</p>");
    expect(clean).toContain('href="https://example.com/story"');
    expect(clean).toContain('target="_blank"');
    expect(clean).toContain('rel="noopener noreferrer"');
    for (const forbidden of [
      "hidden comment",
      "CSS hidden text",
      "CSS opacity zero",
      "Display none",
      "Commented display none",
      "Visibility hidden",
      "Font size zero",
      "Font size 0px",
      "Opacity zero",
      "Zero box",
      "Max height zero",
      "Clip rect zero",
      "Clip path hidden",
      "Hidden attribute",
      "Aria hidden",
      "Template hidden",
      "Noscript hidden",
      "alert(1)",
      "\u200B",
      "\u200E",
      "\u200F",
      "\u2060",
      "\u3164",
      "\uFEFF",
      "\uFFA0",
      "\u202E",
      "\u2066",
      "\u{E0061}",
    ]) {
      expect(clean).not.toContain(forbidden);
    }
  });

  it("blocks dangerous elements and URI schemes while preserving responsive wrappers", async () => {
    const html = [
      '<meta http-equiv="refresh" content="0;url=https://example.com">',
      '<iframe src="https://example.com"></iframe>',
      '<form action="https://example.com"><input type="text"></form>',
      '<a href="javascript:alert(1)">Bad link</a>',
      '<div style="height:0;padding-bottom:56.25%;overflow:hidden"><img src="https://example.com/photo.jpg" alt="Photo"></div>',
    ].join("");

    const clean = await sanitizeEmailHtml(html);
    expect(clean).not.toContain("<meta");
    expect(clean).not.toContain("<iframe");
    expect(clean).not.toContain("<form");
    expect(clean).not.toContain("javascript:");
    expect(clean).toContain('src="https://example.com/photo.jpg"');
  });
  it("supports strict mode for model-generated HTML while preserving clean editorial tags and http(s) links", async () => {
    const html = [
      "<script>alert(1)</script>",
      '<style>.x{display:none}</style><p class="x">Hidden by CSS</p>',
      '<div style="display:none">Hidden inline</div>',
      '<img src="https://evil.example/pixel.png" onerror="alert(1)">',
      '<iframe src="https://evil.example"></iframe>',
      '<form action="https://evil.example"><input type="text"></form>',
      '<svg onload="alert(1)"></svg>',
      '<p data-x="1" onclick="alert(1)">Summary\u200B text with <a href="https://example.com/report">source</a>, <a href="javascript:alert(1)">js</a>, and <a href="mailto:user@example.com">mail</a>.</p>',
      "<table><thead><tr><th>Metric</th></tr></thead><tbody><tr><td>42</td></tr></tbody></table>",
    ].join("");

    const clean = await sanitizeEmailHtml(html, { strict: true });
    expect(clean).toContain("<p>Summary text with ");
    expect(clean).toContain('href="https://example.com/report"');
    expect(clean).toContain('target="_blank"');
    expect(clean).toContain('rel="noopener noreferrer"');
    expect(clean).toContain("<table><thead><tr><th>Metric</th></tr></thead><tbody><tr><td>42</td></tr></tbody></table>");
    for (const forbidden of [
      "<script",
      "alert(1)",
      "Hidden by CSS",
      "Hidden inline",
      "<img",
      "evil.example",
      "<iframe",
      "<form",
      "<input",
      "<svg",
      "data-x",
      "onclick",
      "javascript:",
      "mailto:",
      "\u200B",
    ]) {
      expect(clean).not.toContain(forbidden);
    }
  });
});

describe("stripHiddenHtml", () => {
  it("strips hidden elements, non-content tags, comments, and invisible Unicode while keeping visible HTML", () => {
    const html = `<article><!-- secret --><p>Intro\u200B\u202E\u{E0041}</p><div style="display:none">Hidden</div><span hidden>Also hidden</span><template>Tpl</template><p>Body</p></article>`;
    const clean = stripHiddenHtml(html);
    expect(clean).toBe("<article><p>Intro</p><p>Body</p></article>");
  });
});
