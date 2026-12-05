import { invalid } from "./limits.js";
import { parseSelector } from "./selectors.js";
import type { Extract, Field, HtmlColumn } from "./types.js";

function attribute(name: string, path: string) {
  if (name && !/^[a-zA-Z][\w-]*$/.test(name)) invalid(path, "invalid attribute name");
}

export function validateHtml(html: Extract["html"], fields: Map<string, Field>, listingField?: string) {
  const extracted = new Set<string>();
  function columns(cols: HtmlColumn[], path: string, hasAnchor: boolean) {
    const seen = new Set<string>();
    cols.forEach((c, i) => {
      const p = path + "/columns/" + i;
      if (!fields.has(c.field) || seen.has(c.field)) invalid(p + "/field", "unknown or repeated field");
      seen.add(c.field);
      extracted.add(c.field);
      if (c.preserveBreaks && (c.attribute || c.all || fields.get(c.field).type !== "text"))
        invalid(p + "/preserveBreaks", "requires a scalar text projection");
      if (c.selector) parseSelector(c.selector, p + "/selector");
      attribute(c.attribute, p + "/attribute");
      if (c.scope === "anchor" && !hasAnchor) invalid(p + "/scope", "anchor required");
      const list = ["textList", "urlList"].includes(fields.get(c.field).type);
      if (list !== !!c.all) invalid(p + "/field", "list fields require an all projection");
      if (c.all) {
        if (c.selector || c.attribute) invalid(p + "/all", "choose a single projection");
        parseSelector(c.all.selector, p + "/all/selector");
        attribute(c.all.attribute, p + "/all/attribute");
      }
    });
  }
  if (html.layouts) {
    if (html.items || html.columns) invalid("/extract/html", "choose layouts or item columns");
    const names = new Set<string>();
    html.layouts.forEach((layout, i) => {
      const path = "/extract/html/layouts/" + i;
      if (names.has(layout.name)) invalid(path + "/name", "duplicate layout");
      names.add(layout.name);
      if (!layout.items && !layout.start) invalid(path, "item or start selector required");
      for (const key of ["items", "start", "includeFollowingUntil"] as const) {
        if (layout[key]) parseSelector(layout[key], path + "/" + key);
      }
      if (layout.maxFollowing && !layout.includeFollowingUntil) invalid(path + "/maxFollowing", "stop selector required");
      const anchor = layout.requiredAnchor;
      if (anchor && !anchor.attribute && !anchor.textEquals) invalid(path + "/requiredAnchor", "exact anchor test required");
      if (anchor?.attribute) {
        const attr = anchor.attribute;
        if ("title" in attr && Object.keys(attr).length !== 1) invalid(path + "/requiredAnchor/attribute", "choose one attribute");
        if ("name" in attr) attribute(attr.name, path + "/requiredAnchor/attribute/name");
      }
      columns(layout.columns, path, !!anchor);
    });
  } else {
    parseSelector(html.items, "/extract/html/items");
    columns(html.columns, "/extract/html", false);
  }
  if ([...fields.keys()].some(name => name !== listingField && !extracted.has(name))) invalid("/extract/html/" + (html.layouts ? "layouts" : "columns"), "missing extraction column");
}
