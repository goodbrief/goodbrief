import { limits } from "../limits.js";
import type { Params, Row } from "./types.js";

export function postalAddress(p: Params["postalAddress"], row: Row) {
  const raw = row[p.field];
  if (typeof raw !== "string" || raw.length > limits.value || /[<>]/.test(raw)) return null;
  const lineBreaks = /[\r\n\u2028\u2029]+/u;
  const lines = raw.split(lineBreaks.test(raw) ? lineBreaks : /,+/u).map(line => line.trim()).filter(Boolean);
  if (!lines.length || lines.length > 2) return null;
  const place = lines[lines.length - 1];
  const split = place.search(/\s/u);
  if (split !== p.postcodeDigits) return null;
  const postcode = place.slice(0, split);
  const locality = place.slice(split).trimStart();
  if (!/^\d+$/.test(postcode) || !/\p{L}/u.test(locality)) return null;
  if (p.part === "street") return lines.length === 2 ? lines[0] : null;
  return p.part === "postcode" ? postcode : locality;
}

export function tokenMapper(p: Params["mapToken"]) {
  const table = p.table.map(({ from, to }) => ({ word: from.normalize("NFC").toLowerCase(), to }));
  return (row: Row) => {
    const raw = row[p.field];
    if (typeof raw !== "string" || raw.length > limits.value) return null;
    const text = raw.normalize("NFC").toLowerCase();
    for (const { word, to } of table) {
      // Two UTF-16 units cover the complete adjacent Unicode code point.
      for (let pos = text.indexOf(word); pos >= 0; pos = text.indexOf(word, pos + 1)) {
        const end = pos + word.length;
        if (!/[\p{L}\p{M}\p{N}_]$/u.test(text.slice(Math.max(0, pos - 2), pos)) &&
            !/^[\p{L}\p{M}\p{N}_]/u.test(text.slice(end, end + 2))) return to;
      }
    }
    return null;
  };
}
