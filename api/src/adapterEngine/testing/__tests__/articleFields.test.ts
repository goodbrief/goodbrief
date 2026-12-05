import { expect, it } from "vitest";
import { renderArticleItem } from "../../articleFields.js";
import type { Definition, Field } from "../../types.js";

const def: Definition = { schemaVersion: 1, kind: "newsletter", name: "Bulletin" };
const tracking = "https://track.example.com/open?entry=sample";
const network = { allowedOrigins: ["https://TRACK.example.com:443/"], pathPrefixes: ["/open"] };

it("omits URL fields from article text and title for every field position and display setting", () => {
  const visible: Field[] = [{ name: "label", type: "text" }, { name: "quantity", type: "integer" }];
  const ordinary = { label: "A & <B>", quantity: 0 };
  const content = "<dl><dt>label</dt><dd>A &amp; &lt;B&gt;</dd><dt>quantity</dt><dd>0</dd></dl>";
  for (const type of ["url", "urlList"] as const) {
    for (const display of [undefined, true, false]) {
      for (const name of ["detailLink", "link", "other", "toString"]) {
        for (let i = 0; i <= visible.length; i++) {
          const fields = [...visible];
          fields.splice(i, 0, { name, type, display });
          const row = { ...ordinary, [name]: type === "url" ? tracking : [tracking] };
          expect(renderArticleItem({ ...def, network, fields, publish: { titleField: name } }, row))
            .toEqual({ title: def.name, content });
          expect(row[name]).toEqual(type === "url" ? tracking : [tracking]);
        }
      }
    }
  }
});

it("preserves legacy field order, escaping, object formatting and missing-title fallback", () => {
  const fields: Field[] = [{ name: "title", type: "text" }, { name: "cost", type: "money" }, { name: "tags", type: "textList" }];
  const pin = { ...def, fields, publish: { titleField: "title" } };
  const data = { tags: ["<sale>"], cost: { amount: 0, currency: "EUR" }, title: "<Sample>" };
  expect(renderArticleItem(pin, data)).toEqual({ title: "<Sample>",
    content: "<dl><dt>title</dt><dd>&lt;Sample&gt;</dd><dt>cost</dt><dd>{&quot;amount&quot;:0,&quot;currency&quot;:&quot;EUR&quot;}</dd><dt>tags</dt><dd>[&quot;&lt;sale&gt;&quot;]</dd></dl>" });
  expect(renderArticleItem(pin, {})).toEqual({ title: def.name, content: "<dl></dl>" });
  const hidden = { ...pin, fields: fields.map(f => ({ ...f, display: false })) };
  expect(renderArticleItem(hidden, data)).toEqual({ title: def.name, content: "<dl></dl>" });
});

it("suppresses a policy URL copied into text, lists or a title without matching a different origin", () => {
  const fields: Field[] = [{ name: "note", type: "text" }, { name: "tags", type: "textList" }];
  const pin = { ...def, fields, network, publish: { titleField: "note" } };
  for (const url of [tracking, "HTTPS://TRACK.EXAMPLE.COM:443/other", "https://track.example.com"]) {
    const row = { note: `More <a href="${url}">info</a>`, tags: ["A", `See ${url}`] };
    expect(renderArticleItem(pin, row)).toEqual({ title: def.name, content: "<dl></dl>" });
  }
  const price = { amount: 1, currency: "EUR", qualifier: tracking };
  expect(renderArticleItem({ ...def, network, fields: [{ name: "price", type: "money" }] }, { price }).content).toBe("<dl></dl>");
  for (const text of ["See https://track.example.com.example.org/open", "See https://track.example.com@example.com/open"]) {
    expect(renderArticleItem(pin, { note: text })).toEqual({ title: text, content: `<dl><dt>note</dt><dd>${text}</dd></dl>` });
  }
});

it("renders one escaped, policy-checked canonical anchor alongside visible fields", () => {
  const pin: Definition = { ...def, network, fields: [
    { name: "link", type: "url" }, { name: "caption", type: "text" }, { name: "internal", type: "text", display: false },
  ] };
  const row = { link: tracking, caption: "Workshop", internal: "Hidden" };
  const caption = "<dt>caption</dt><dd>Workshop</dd>";
  const canonical = "https://track.example.com/open/1?entry=1&part=2";
  expect(renderArticleItem(pin, { ...row, $canonicalUrl: canonical }).content).toBe(
    '<dl><dt>Listing</dt><dd><a href="https://track.example.com/open/1?entry=1&amp;part=2" rel="noopener noreferrer">View listing</a></dd>' + caption + "</dl>");
  for (const url of ["", "https://example.org/open", "https://track.example.com/other", "http://track.example.com/open"])
    expect(renderArticleItem(pin, { ...row, $canonicalUrl: url }).content).toBe("<dl>" + caption + "</dl>");
});

it("limits both pending and verified issue cards to their visible display fields", () => {
  const pin: Definition = { ...def, network, view: { fields: ["title", "cost", "hidden", "note"] }, fields: [
    { name: "title", type: "text" }, { name: "cost", type: "money" }, { name: "hidden", type: "text", display: false },
    { name: "note", type: "text" }, { name: "other", type: "text" },
  ] };
  const row = { title: "<Sample>", cost: { amount: null, currency: "CHF", qualifier: "On request" },
    hidden: "Hidden", note: tracking, other: "Unselected", $canonicalUrl: "https://track.example.com/open/1" };
  const fields = "<dt>title</dt><dd>&lt;Sample&gt;</dd><dt>cost</dt><dd>On request</dd>";
  expect(renderArticleItem(pin, row, "pending").content).toBe("<dl><dt>Status</dt><dd>Pending</dd>" + fields + "</dl>");
  expect(renderArticleItem(pin, row, "card").content).toBe(
    '<dl><dt>Listing</dt><dd><a href="https://track.example.com/open/1" rel="noopener noreferrer">View listing</a></dd>' + fields + "</dl>");
});
