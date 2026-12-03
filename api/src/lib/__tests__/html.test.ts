import { describe, it, expect } from "vitest";
import { escapeHtml, safeExternalUrl } from "../html.js";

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
