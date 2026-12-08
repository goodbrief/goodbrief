import { describe, it, expect } from "vitest";
import { parseMarkdown, sanitizeHtml } from "@/lib/markdownUtils";

describe("parseMarkdown", () => {
  it("renders inline formatting and escapes quotes in link titles", () => {
    const html = parseMarkdown('[**bold** label](https://example.com/a "say \\"hi\\"")');
    expect(html).toContain('href="https://example.com/a"');
    expect(html).toContain('title="say &quot;hi&quot;"');
    expect(html).toContain("<strong>bold</strong> label</a>");
  });
});

describe("sanitizeHtml", () => {
  it("preserves normal article markup, allowlisted classes, links, and allowed images", () => {
    const html = [
      '<div class="ai-summary"><h2>Summary</h2><p><strong>Bold</strong> and <em>italic</em>.</p></div>',
      '<div class="article-gallery"><figure class="gb-figure">',
      '<img src="https://example.com/photo.jpg" alt="Photo" loading="lazy" />',
      '<figcaption class="gb-caption">Caption <span class="gb-caption-src">Wire</span></figcaption>',
      "</figure></div>",
      '<p><a href="https://example.com/story">Read more</a></p>',
    ].join("");
    const out = sanitizeHtml(html);
    expect(out).toContain('<div class="ai-summary">');
    expect(out).toContain('<figure class="gb-figure">');
    expect(out).toContain('<figcaption class="gb-caption">Caption <span class="gb-caption-src">Wire</span></figcaption>');
    expect(out).toContain('src="https://example.com/photo.jpg"');
    expect(out).toContain('referrerpolicy="no-referrer"');
    expect(out).toContain('<a href="https://example.com/story" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Read more</a>');
  });

  it("strips dangerous tags, attributes, and untrusted classes", () => {
    const html = [
      '<div id="clobber" data-x="1" class="fixed ai-summary" style="color:red">',
      "<p>Visible</p>",
      "<script>alert(1)</script><style>body{display:none}</style>",
      '<form action="/x"><input name="a"><textarea>t</textarea><select><option>opt</option></select><button>Go</button></form>',
      '<svg><text>svg-x</text></svg><math><mtext>math-x</mtext></math>',
      '<iframe src="https://example.com"></iframe><object data="https://example.com"></object><embed src="https://example.com"><template><p>tpl</p></template>',
      '<img src="https://example.com/a.png" srcset="https://other.example/b.png 2x" onerror="alert(1)">',
      "</div>",
    ].join("");
    const out = sanitizeHtml(html);
    expect(out).toContain('class="ai-summary"');
    expect(out).toContain("<p>Visible</p>");
    for (const forbidden of [
      "fixed", "style=", "id=", "data-x", "srcset", "onerror",
      "<script", "<style", "<form", "<input", "<button", "<textarea", "<select", "opt",
      "<svg", "svg-x", "<math", "math-x", "<iframe", "<object", "<embed", "<template", "tpl",
    ]) {
      expect(out).not.toContain(forbidden);
    }
  });

  it("reuses shared hidden-element and invisible-Unicode stripping", () => {
    const html = [
      "<p>Safe&#8203; text&#x202E;\u3164\uFFA0 &#xE0061;&#xE0062; می\u200Cخواهم 👨‍👩‍👧‍👦</p>",
      '<p style="font-size:0.875rem;color:rgb(255,255,0);transform:scale(0.5)">Kept</p>',
      "<div hidden>secret-hidden</div>",
      '<span aria-hidden="true">secret-aria</span>',
      '<div style="display: none !important">secret-display</div>',
      '<div style="font-size: 0.5px">secret-tiny</div>',
      '<span style="color: transparent">secret-color</span>',
      '<span style="color: rgba(0,0,0,0)">secret-rgba</span>',
      '<span style="color: #fff0">secret-hex4</span>',
      '<div style="transform: scale(0)">secret-scale</div>',
      '<div style="position:absolute;left:-9999px">secret-offscreen</div>',
      '<span class="sr-only">secret-sr</span><span class="visuallyhidden">secret-vh</span>',
      '<div class="preheader">secret-pre</div><span class="text-transparent">secret-tt</span><div class="hidden">secret-tw</div>',
    ].join("");
    const out = sanitizeHtml(html);
    expect(out).toBe("<p>Safe text  می\u200Cخواهم 👨‍👩‍👧‍👦</p><p>Kept</p>");
  });

  it("enforces href and img src allowlists with noopener, noreferrer, and no-referrer", () => {
    const cached = "/api/storage/cached-image/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg";
    const out = sanitizeHtml([
      '<a/href="https://example.com/a">ok</a>',
      '<a href="mailto:reader@example.com">mail</a>',
      '<a href="javascript:alert(1)">js</a>',
      '<a href="newsletter://spoof/1">nl</a>',
      `<img src="${cached}" alt="cached">`,
      '<img src="https://example.com/ok.png" alt="ok">',
      '<img src="data:image/png;base64,AAAA"><img src="blob:https://example.com/1"><img src="x">',
    ].join(""));
    expect(out).toContain('<a href="https://example.com/a" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">ok</a>');
    expect(out).toContain('<a href="mailto:reader@example.com" rel="noopener noreferrer" referrerpolicy="no-referrer">mail</a>');
    expect(out).toContain("<a>js</a><a>nl</a>");
    expect(out).toContain(`src="${cached}"`);
    expect(out).toContain('src="https://example.com/ok.png"');
    expect(out).not.toContain("data:image");
    expect(out).not.toContain("blob:");
    expect(out).not.toContain('src="x"');
  });

  it("keeps safe layout attributes but drops unsafe values and unsafe URL attributes", () => {
    const out = sanitizeHtml(
      '<table width="100%" align="center" cellpadding="0"><tr><td width="600" valign="top">'
      + '<img src="https://example.com/a.png" width="564" height="300">'
      + '<img src="https://example.com/b.png" width="javascript:alert(1)">'
      + '<a href="javascript:alert(2)">js</a></td></tr></table>',
    );
    expect(out).toContain('<table width="100%" align="center" cellpadding="0">');
    expect(out).toContain('<td width="600" valign="top">');
    expect(out).toContain('width="564"');
    expect(out).toContain('height="300"');
    expect(out).not.toContain("javascript:");
  });

  it("discloses mismatched destination hosts when link text is a URL", () => {
    const spoofed = sanitizeHtml(parseMarkdown("[https://trusted.example/doc](https://other.example/x)"));
    expect(spoofed).toContain(">https://trusted.example/doc (other.example)</a>");
    expect(sanitizeHtml(spoofed)).toContain(">https://trusted.example/doc (other.example)</a>");
    expect(sanitizeHtml('<a href="https://other.example">https://trusted.example@other.example</a>')).toContain("(other.example)</a>");
    expect(sanitizeHtml('<a href="https://other.example"><span style="display:none">note </span>https://trusted\u200B.example</a>')).toContain(">https://trusted.example (other.example)</a>");
    expect(sanitizeHtml(parseMarkdown("[https://www.example.com/a](https://example.com/b)"))).toContain(">https://www.example.com/a</a>");
    expect(sanitizeHtml(parseMarkdown("[chart.png](https://example.com/report)"))).toContain(">chart.png</a>");
  });

  it("blocks arbitrary remote images in ai_markdown mode while keeping cached and allowlisted images", () => {
    const cached = "/api/storage/cached-image/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png";
    const signed = "https://storage.example.com/signed/chart.png?sig=1";
    const md = [
      "Answer with ![remote](https://other.example/track.png)",
      '<img src="https://other.example/api/storage/cached-image/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png">',
      `<img src="${cached}?leak=1">`,
      `<img src="${cached}" alt="cached">`,
      `<img src="${signed}" alt="signed">`,
    ].join("\n\n");
    const out = sanitizeHtml(parseMarkdown(md), { mode: "ai_markdown", allowedImageUrls: new Set([signed]) });
    expect(out).not.toContain("other.example");
    expect(out).not.toContain("leak=1");
    expect(out).toContain(`src="${cached}"`);
    expect(out).toContain(`src="${signed}"`);
  });
});
