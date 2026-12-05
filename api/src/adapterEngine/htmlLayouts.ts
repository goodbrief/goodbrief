import { limits, PreviewLimit } from "./limits.js";
import { parseSelector, select } from "./selectors.js";
import type { Extract, HtmlColumn, Layout } from "./types.js";

type Row = Record<string, unknown>;
type ReadText = (el: Element, preserveBreaks?: boolean) => string | symbol;
const exceeded = () => { throw new PreviewLimit("Extraction limit exceeded"); };

export function projectHtml(root: Element, spec: Extract["html"], visit: () => void, readText: ReadText) {
  const parsed = new Map<string, ReturnType<typeof parseSelector>>();
  function find(el: Element, selector: string, limit: number) {
    if (!parsed.has(selector)) parsed.set(selector, parseSelector(selector, "/extract/html"));
    return select(el, parsed.get(selector), visit, limit);
  }
  function bounded(el: Element, selector: string) {
    const found = find(el, selector, limits.items + 1);
    if (found.length > limits.items) exceeded();
    return found;
  }
  function project(group: Element[], columns: HtmlColumn[], anchor?: Element) {
    const row: Row = Object.create(null);
    for (const col of columns) {
      const scope = col.scope === "document" ? [root] : col.scope === "anchor" ? [anchor] : group;
      const selector = col.all?.selector ?? col.selector;
      const attribute = col.all?.attribute ?? col.attribute;
      const limit = col.all?.limit ?? 1;
      const values: unknown[] = [];
      for (const el of scope) {
        for (const match of selector ? find(el, selector, limit - values.length) : [el]) {
          values.push(attribute ? match.getAttribute(attribute) : readText(match, col.preserveBreaks));
        }
        if (values.length >= limit) break;
      }
      row[col.field] = col.all ? values : values[0];
    }
    return row;
  }
  if (!spec.layouts) return bounded(root, spec.items).map(el => project([el], spec.columns));

  // Discover all starts before extending any group, including starts of other layouts.
  // A sibling group can never cross the next recognized card start.
  const candidates = new Map<Element, Layout[]>();
  function ancestors(nodes: Iterable<Element>) {
    const parents = new Set<Element>();
    for (const node of nodes) {
      for (let el = node.parentElement; el && !parents.has(el); el = el.parentElement) {
        visit();
        parents.add(el);
      }
    }
    return parents;
  }
  const stops = new Map<Layout, Set<Element>>();
  for (const layout of spec.layouts) {
    if (layout.includeFollowingUntil) {
      const markers = bounded(root, layout.includeFollowingUntil);
      stops.set(layout, new Set([...markers, ...ancestors(markers)]));
    }
    for (const start of bounded(root, layout.items ?? layout.start)) {
      if (layout.items && layout.start && !find(start, layout.start, 1).length) continue;
      let item = start;
      for (let i = 0; i < (layout.ancestorLevels ?? 0); i++) {
        visit();
        item = item?.parentElement;
        if (!item || item === root) break;
      }
      if (!item || item === root) continue;
      if (!candidates.has(item)) candidates.set(item, []);
      const alternatives = candidates.get(item);
      if (!alternatives.includes(layout)) alternatives.push(layout);
      if (candidates.size > limits.items) exceeded();
    }
  }
  function required(group: Element[], rule: Layout["requiredAnchor"]) {
    const attribute = rule.attribute && ("title" in rule.attribute
      ? { name: "title", value: rule.attribute.title } : rule.attribute);
    let fallback: Element | undefined;
    for (const el of group) {
      const links = bounded(el, rule.tag);
      if (el.localName === rule.tag) links.unshift(el);
      for (const link of links) {
        if (attribute && link.getAttribute(attribute.name) === attribute.value) return link;
        if (!fallback && rule.textEquals && (!attribute || !link.hasAttribute(attribute.name)) &&
            readText(link) === rule.textEquals) fallback = link;
      }
    }
    return fallback;
  }
  const containsStart = ancestors(candidates.keys());
  const rows: Row[] = [];
  const ordered = [...candidates.keys()].sort((a, b) => a.compareDocumentPosition(b) & 4 ? -1 : 1);
  for (const item of ordered) {
    if (containsStart.has(item)) continue;
    for (const layout of candidates.get(item)) {
      const group = [item];
      if (stops.has(layout)) {
        let sibling = item.nextElementSibling;
        while (sibling && group.length <= (layout.maxFollowing ?? 1)) {
          visit();
          if (stops.get(layout).has(sibling) || candidates.has(sibling) || containsStart.has(sibling)) break;
          group.push(sibling);
          sibling = sibling.nextElementSibling;
        }
      }
      const anchor = layout.requiredAnchor && required(group, layout.requiredAnchor);
      if (layout.requiredAnchor && !anchor) continue;
      rows.push(project(group, layout.columns, anchor));
      break;
    }
  }
  return rows;
}
