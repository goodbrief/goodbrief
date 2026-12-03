import { describe, it, expect } from "vitest";
import { parseMarkdown, addTargetBlank, sanitizeHtml } from "@/lib/markdownUtils";

describe("parseMarkdown", () => {
  it("renders **bold** to a <strong> element", () => {
    const html = parseMarkdown("**bold** text");
    // marked wraps inline content in a <p>; the load-bearing part is the strong tag.
    expect(html).toContain("<strong>bold</strong>");
  });

  it("renders a markdown link and opens it in a new tab via the custom renderer", () => {
    const html = parseMarkdown("[link](https://example.com)");
    // Custom renderer in markdownUtils builds:
    //   <a href="https://example.com" target="_blank" rel="noopener noreferrer">link</a>
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    // The link text comes from tokens[].raw ?? text — for plain text that is "link".
    expect(html).toContain(">link</a>");
  });

  it("renders a titled link including the title attribute", () => {
    const html = parseMarkdown('[t](https://e.com "hi")');
    expect(html).toContain('title="hi"');
    expect(html).toContain('target="_blank"');
  });
});

describe("addTargetBlank", () => {
  it("injects target + rel into a bare <a> tag", () => {
    const out = addTargetBlank('<a href="https://x.com">y</a>');
    // The regex /<a\s/gi replaces "<a " with the attribute prefix, preserving the rest.
    expect(out).toBe(
      '<a target="_blank" rel="noopener noreferrer" href="https://x.com">y</a>',
    );
  });

  it("is case-insensitive and patches every <a> occurrence", () => {
    const out = addTargetBlank('<A href="a">1</A><a href="b">2</a>');
    // Both opening tags get patched; closing tags (</A>, </a>) have no trailing
    // <a + whitespace so they are untouched.
    expect(out).toBe(
      '<a target="_blank" rel="noopener noreferrer" href="a">1</A>' +
        '<a target="_blank" rel="noopener noreferrer" href="b">2</a>',
    );
  });
});

describe("sanitizeHtml", () => {
  it("strips <script> tags", () => {
    const out = sanitizeHtml('<p>ok</p><script>alert(1)</script>');
    expect(out).toContain("<p>ok</p>");
    expect(out).not.toContain("<script");
    expect(out).not.toContain("alert(1)");
  });

  it("strips on* event-handler attributes but keeps the element", () => {
    const out = sanitizeHtml('<img src="x" onerror="alert(1)">');
    expect(out).not.toContain("onerror");
    expect(out).not.toContain("alert(1)");
    expect(out).toContain("<img");
  });

  it("keeps safe tags and the allowlisted target/rel attributes on links", () => {
    const out = sanitizeHtml(
      '<a href="https://e.com" target="_blank" rel="noopener noreferrer">hi</a>',
    );
    expect(out).toContain("<a");
    expect(out).toContain('href="https://e.com"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).toContain(">hi</a>");
  });
});
