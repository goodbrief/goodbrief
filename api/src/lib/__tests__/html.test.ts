import { describe, it, expect } from "vitest";
import {
  escapeHtml,
  isEmailMarkdownHeading,
  renderEmailMarkdown,
  renderEmailMarkdownInline,
  renderEmailMarkdownLine,
  safeExternalUrl,
} from "../html.js";

describe("escapeHtml", () => {
  it("escapes all five HTML-significant characters", () => {
    // & is replaced first, so the &amp;/&lt;/... entities are NOT double-escaped.
    expect(escapeHtml("&<>\"'")).toBe("&amp;&lt;&gt;&quot;&#39;");
  });

  it("escapes ampersand exactly once (no double-encoding of introduced entities)", () => {
    // Input "<a>&": & -> &amp;, then < -> &lt;, then > -> &gt;.
    // The & introduced by &amp; is not re-escaped because the & pass already ran.
    expect(escapeHtml("<a>&")).toBe("&lt;a&gt;&amp;");
  });

  it("escapes single and double quotes (attribute-breakout chars)", () => {
    expect(escapeHtml('he said "hi"')).toBe("he said &quot;hi&quot;");
    expect(escapeHtml("it's")).toBe("it&#39;s");
  });

  it("neutralizes a script-injection attempt in a text position", () => {
    expect(escapeHtml("<script>alert('x')</script>")).toBe(
      "&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;"
    );
  });

  it("leaves a benign string untouched", () => {
    expect(escapeHtml("hello world")).toBe("hello world");
    expect(escapeHtml("")).toBe("");
  });

  it("returns empty string for null and undefined (does not throw)", () => {
    expect(() => escapeHtml(null)).not.toThrow();
    expect(() => escapeHtml(undefined)).not.toThrow();
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
  });

  it("coerces non-string primitives to string without throwing", () => {
    expect(() => escapeHtml(42)).not.toThrow();
    expect(escapeHtml(42)).toBe("42");
    expect(escapeHtml(0)).toBe("0");
    expect(escapeHtml(true)).toBe("true");
    expect(escapeHtml(false)).toBe("false");
  });

  it("coerces a number whose string form contains no special chars", () => {
    expect(escapeHtml(-3.5)).toBe("-3.5");
  });

  it("coerces objects/arrays via String() and then escapes the result", () => {
    // String([1,2]) === "1,2" (no special chars to escape)
    expect(escapeHtml([1, 2])).toBe("1,2");
    // String({}) === "[object Object]" (no special chars to escape)
    expect(escapeHtml({})).toBe("[object Object]");
  });

  it("always returns a string type", () => {
    expect(typeof escapeHtml(undefined)).toBe("string");
    expect(typeof escapeHtml(123)).toBe("string");
    expect(typeof escapeHtml("<x>")).toBe("string");
  });
});

describe("safeExternalUrl", () => {
  it("returns the URL for a valid https URL (canonical form unchanged)", () => {
    expect(safeExternalUrl("https://example.com/path?q=1#frag")).toBe(
      "https://example.com/path?q=1#frag"
    );
  });

  it("returns the URL for a valid http URL, normalizing the empty path to '/'", () => {
    // WHATWG URL adds a trailing slash on the path for special schemes.
    expect(safeExternalUrl("http://example.com")).toBe("http://example.com/");
  });

  it("lowercases scheme and host during normalization", () => {
    expect(safeExternalUrl("HTTPS://Example.COM")).toBe("https://example.com/");
  });

  it("preserves userinfo, port, and path for https URLs", () => {
    expect(safeExternalUrl("https://reader:demo@example.com:8443/x")).toBe(
      "https://reader:demo@example.com:8443/x"
    );
  });

  it("blocks javascript: scheme (returns null)", () => {
    expect(safeExternalUrl("javascript:alert(1)")).toBeNull();
  });

  it("blocks data: scheme (returns null)", () => {
    expect(safeExternalUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
  });

  it("blocks vbscript: scheme (returns null)", () => {
    expect(safeExternalUrl("vbscript:msgbox(1)")).toBeNull();
  });

  it("blocks other non-http(s) schemes (cid:, file:, ftp:)", () => {
    expect(safeExternalUrl("cid:part1@example.com")).toBeNull();
    expect(safeExternalUrl("file:///etc/passwd")).toBeNull();
    expect(safeExternalUrl("ftp://example.com/x")).toBeNull();
  });

  it("returns null for malformed / non-absolute URL strings", () => {
    // No scheme -> new URL() throws -> caught -> null.
    expect(safeExternalUrl("not a url")).toBeNull();
    expect(safeExternalUrl("example.com")).toBeNull();
    expect(safeExternalUrl("//example.com/path")).toBeNull();
    expect(safeExternalUrl("/relative/path")).toBeNull();
  });

  it("returns null for empty string", () => {
    expect(safeExternalUrl("")).toBeNull();
  });

  it("returns null for non-string inputs (does not throw)", () => {
    expect(() => safeExternalUrl(null as unknown)).not.toThrow();
    expect(safeExternalUrl(null as unknown)).toBeNull();
    expect(safeExternalUrl(undefined as unknown)).toBeNull();
    expect(safeExternalUrl(123 as unknown)).toBeNull();
    expect(safeExternalUrl({} as unknown)).toBeNull();
  });

  it("does not accept a whitespace-prefixed javascript URL", () => {
    // WHATWG URL trims the leading space, so it parses as javascript:alert(1),
    // which is then rejected by the http(s)-only protocol check -> null.
    expect(safeExternalUrl(" javascript:alert(1)")).toBeNull();
  });
});

describe("renderEmailMarkdown", () => {
  it("escapes raw HTML tags, attributes and raw links as inert text", () => {
    const html = renderEmailMarkdown([
      '<a href="https://example.com" onclick="bad()">raw link</a>',
      '<img src="https://example.com/pixel.png" onerror="bad()">',
      '<div style="display:none">hidden note</div>',
      "<script>bad()</script><style>body{display:none}</style>",
    ].join("\n"));

    expect(html).not.toContain("<a ");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<style>");
    expect(html).not.toContain('<div style="display:none">');
    expect(html).toContain("&lt;a href=&quot;https://example.com&quot; onclick=&quot;bad()&quot;&gt;raw link&lt;/a&gt;");
    expect(html).toContain("&lt;img src=&quot;https://example.com/pixel.png&quot; onerror=&quot;bad()&quot;&gt;");
    expect(html).toContain("&lt;div style=&quot;display:none&quot;&gt;hidden note&lt;/div&gt;");
    expect(html).toContain("&lt;script&gt;bad()&lt;/script&gt;&lt;style&gt;body{display:none}&lt;/style&gt;");
  });

  it("preserves headings, bullets, bold, italic, and safe http(s) markdown links", () => {
    const html = renderEmailMarkdown([
      "# Main Heading",
      "## Sub Heading",
      "**Section Heading**",
      "- Bullet with **bold** and *italic*",
      "* Star bullet with *italic* text",
      "• Dot bullet with [Example](https://example.com/path?a=1&b=2)",
      "Paragraph with **[Bold Link](https://example.com/Wiki_(test))** and [**Label**](http://example.com/item).",
    ].join("\n"));

    expect(html).toContain("<h2 ");
    expect(html).toContain(">Main Heading</h2>");
    expect(html).toContain(">Sub Heading</h3>");
    expect(html).toContain("><strong>Section Heading</strong></h3>");
    expect(html).toContain("Bullet with <strong>bold</strong> and <em>italic</em></div>");
    expect(html).toContain("Star bullet with <em>italic</em> text</div>");
    expect(html).toContain(
      '<a href="https://example.com/path?a=1&amp;b=2" target="_blank" rel="noopener noreferrer" style="color:#0066cc">Example</a>',
    );
    expect(html).not.toContain("&amp;amp;");
    expect(html).toContain(
      '<strong><a href="https://example.com/Wiki_(test)" target="_blank" rel="noopener noreferrer" style="color:#0066cc">Bold Link</a></strong>',
    );
    expect(html).toContain(
      '<a href="http://example.com/item" target="_blank" rel="noopener noreferrer" style="color:#0066cc"><strong>Label</strong></a>',
    );
  });

  it("drops non-http(s) markdown links and markdown images to escaped text", () => {
    const html = renderEmailMarkdown([
      "[Run](javascript:alert(1))",
      "[Spaced](javascript: alert(1))",
      "[Data](data:text/html,<script>bad()</script>)",
      "[Local](file:///etc/passwd)",
      "[BadQuote](https://example.com/path \"onmouseover=bad()\")",
      "![tracker](https://example.com/pixel.png)",
      "[<img src=x>](javascript:alert(1))",
    ].join("\n"));

    expect(html).not.toContain("<a ");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:text/html");
    expect(html).not.toContain("file:///");
    expect(html).toContain(">Run</p>");
    expect(html).toContain(">Spaced</p>");
    expect(html).toContain(">Data</p>");
    expect(html).toContain(">Local</p>");
    expect(html).toContain(">BadQuote</p>");
    expect(html).toContain(">tracker</p>");
    expect(html).toContain("&lt;img src=x&gt;");
  });

  it("supports citation rendering, trailing HTML, and resists NUL placeholder spoofing", () => {
    const line = renderEmailMarkdownLine("- Point [[1]] \0L0\0 [Ref](https://example.com)", {
      renderCitation: (n) => `<sup>[${n}]</sup>`,
      trailingHtml: "<br><span>extra</span>",
    });
    expect(line).toContain("Point <sup>[1]</sup> L0 ");
    expect(line).toContain('<a href="https://example.com/" target="_blank" rel="noopener noreferrer" style="color:#0066cc">Ref</a></div><br><span>extra</span>');
    expect(isEmailMarkdownHeading("**Only Heading**")).toBe(true);
    expect(isEmailMarkdownHeading("**One** and **Two**")).toBe(false);
    expect(renderEmailMarkdownInline("Plain & <raw>")).toBe("Plain &amp; &lt;raw&gt;");
  });
});
