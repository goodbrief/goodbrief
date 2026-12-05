import { JSDOM, VirtualConsole } from "jsdom";
import createDOMPurify from "dompurify";
import { checkJson } from "./schema.js";
import { DefinitionError, limits, PreviewLimit } from "./limits.js";
import { projectHtml } from "./htmlLayouts.js";
import { jsonPath } from "./selectors.js";
import type { Extract } from "./types.js";

type Row = Record<string, unknown>;
const tooLong = Symbol("field length exceeded");
const exceeded = () => { throw new PreviewLimit("Extraction limit exceeded"); };

function withHtmlBody<T>(body: string, read: (root: HTMLElement, dom: JSDOM) => T): T {
  // Bound markup before parsing. DOMParser builds an inert document without a
  // browsing context. Do not set innerHTML or move subtrees before checking depth:
  // jsdom recurses when detaching a deeply nested document fragment.
  let tags = 0;
  for (const _ of body.matchAll(/<[a-z]/gi)) if (++tags > limits.markupStarts) exceeded();
  const dom = new JSDOM("", { virtualConsole: new VirtualConsole() });
  try {
    let doc: Document;
    try { doc = new dom.window.DOMParser().parseFromString(body, "text/html"); }
    catch (error) {
      if (error instanceof RangeError) exceeded();
      throw error;
    }
    let nodes = 0;
    function boundTree(parent: Node, depth: number) {
      if (depth > limits.depth || ++nodes > limits.treeNodes) exceeded();
      for (let n = parent.firstChild; n; n = n.nextSibling) {
        boundTree(n, depth + 1);
        if (n instanceof dom.window.HTMLTemplateElement) boundTree(n.content, depth + 1);
      }
    }
    boundTree(doc, 0);
    const root = doc.body;
    if (!(root instanceof dom.window.HTMLBodyElement)) return read(null, dom);
    createDOMPurify(dom.window as unknown as Parameters<typeof createDOMPurify>[0]).sanitize(root, {
      IN_PLACE: true, USE_PROFILES: { html: true },
      FORBID_TAGS: ["style", "script", "iframe", "object", "embed", "form", "base", "meta", "link", "template"],
      FORBID_ATTR: ["style", "srcdoc", "formaction", "ping"],
    });
    return read(root, dom);
  } finally { dom.window.close(); }
}

export function bodyHasMarker(body: string, html: boolean, markers: string[]) {
  const includes = (text: string) => markers.some(marker => text.includes(marker));
  return html ? withHtmlBody(body, root => !!root && includes(root.textContent)) : includes(body);
}

function htmlRows(body: string, spec: Extract["html"], marker?: string, linkAllowed?: (href: string) => boolean) {
  return withHtmlBody(body, (root, dom) => {
    if (!root) return { rows: [], matched: 0, markerFound: false, linksPresent: false };
    const doc = root.ownerDocument;
    let visits = 0;
    const visit = () => { if (++visits > limits.visits) exceeded(); };
    function readText(el: Element, preserveBreaks = false) {
      const walker = doc.createTreeWalker(el, dom.window.NodeFilter.SHOW_ALL);
      let text = "";
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        visit();
        if (n.nodeType === 3) text += n.nodeValue;
        else if (preserveBreaks && n.nodeName === "BR") text += "\n";
        if (text.length > limits.value) return tooLong;
      }
      return text;
    }
    const rows = projectHtml(root, spec, visit, readText);
    const linksPresent = !!linkAllowed && Array.from(root.querySelectorAll("a[href]")).some(anchor => {
      visit();
      return linkAllowed(anchor.getAttribute("href"));
    });
    return { rows, linksPresent, matched: rows.length, markerFound: !rows.length && !!marker && root.textContent.includes(marker) };
  });
}

function jsonRows(body: string, spec: Extract["json"]): Row[] {
  let data: unknown;
  try { data = JSON.parse(body); } catch { throw new PreviewLimit("Invalid JSON body"); }
  try { checkJson(data, "", limits.depth, limits.treeNodes, limits.bodyBytes); }
  catch (err) {
    if (err instanceof DefinitionError) throw new PreviewLimit("Invalid or oversized JSON body");
    throw err;
  }
  let visits = 0;
  function follow(start: unknown, parts: string[], cap: number) {
    let level = [start];
    for (const part of parts) {
      const next: unknown[] = [];
      for (const value of level) {
        if (++visits > limits.visits) exceeded();
        if (part === "*") {
          if (!Array.isArray(value)) continue;
          if (next.length + value.length > cap) exceeded();
          next.push(...value);
        } else if (value && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, part)) {
          next.push(value[part]);
        }
      }
      level = next;
    }
    return level;
  }
  const items = follow(data, jsonPath(spec.items, "", true), limits.items);
  const columns = spec.columns.map(c => ({ field: c.field, parts: jsonPath(c.path, "", false) }));
  return items.map(item => Object.fromEntries(columns.map(c => [c.field, follow(item, c.parts, 1)[0]])));
}

function lineRows(body: string, spec: Extract["lines"]): Row[] {
  if (Buffer.byteLength(body) > (spec.maxBytes ?? limits.bodyBytes)) exceeded();
  const lines = body.split(/\r?\n/, limits.items + 1);
  if (lines.length > limits.items) exceeded();
  const count = Math.max(...spec.columns.map(c => c.index)) + 1;
  const marker = spec.delimiter.trim();
  return lines.map(line => {
    const cells = line.trim().split(spec.delimiter, count + 1);
    const row: Row = Object.create(null);
    if (cells.length !== count || /\p{Cc}/u.test(line.trim())) return row;
    // Reject an extra marker with malformed spacing inside a delimited value.
    if (marker && marker !== spec.delimiter && cells.some(cell => cell.includes(marker))) return row;
    for (const c of spec.columns) {
      const cell = cells[c.index];
      if (!c.prefix || cell.startsWith(c.prefix)) row[c.field] = cell.slice(c.prefix?.length ?? 0);
    }
    return row;
  });
}

export function extractRows(body: string, spec: Extract, marker?: string, linkAllowed?: (href: string) => boolean) {
  if (spec.html) return htmlRows(body, spec.html, marker, linkAllowed);
  const rows = spec.json ? jsonRows(body, spec.json) : lineRows(body, spec.lines);
  // The lines extractor retains malformed lines as empty rows for A1 rejection diagnostics.
  const matched = spec.lines ? rows.filter(row => Object.keys(row).length > 0).length : rows.length;
  return { rows, matched, linksPresent: false, markerFound: !matched && !!marker && body.includes(marker) };
}
