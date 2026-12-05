import { escapeHtml } from "../lib/html.js";
import { fields, fieldValue } from "./predicate.js";
import { invalid } from "./types.js";

const templateFields = [...fields,"source"];
function tokens(template: string, allowed: readonly string[], each: boolean) {
  let inLoop = false;
  return template.split(/({{[^{}]*}})/).map(text => {
    if (!text.startsWith("{{") || !text.endsWith("}}")) {
      if (text.includes("{{") || text.includes("}}")) invalid("Malformed template.");
      return {text};
    }
    const name = text.slice(2,-2).trim();
    if (each && name === "#each items" && !inLoop) { inLoop=true; return {start:true}; }
    if (each && name === "/each" && inLoop) { inLoop=false; return {end:true}; }
    if (!allowed.includes(name)) invalid("Unsupported template field.");
    return {name};
  }).map((token,i) => { if (i===0 && inLoop) invalid("Unclosed template loop."); return token; });
}
export function validateTemplate(text: string, caption = false) {
  tokens(text, caption ? ["caption","alt","title","source"] : templateFields,!caption);
}
export function renderTemplate(template:string, items: Record<string,unknown>[], caption=false, html=true): string {
  const parts = tokens(template,caption ? ["caption","alt","title","source"] : templateFields,!caption);
  let out = "", bytes = 0;
  const write = (value: string) => {
    bytes += Buffer.byteLength(value);
    if (bytes>20000) invalid("Template output exceeded 20 KB.");
    out += value;
  };
  function render(part: typeof parts[number], item: Record<string,unknown>) {
    const v = part.name === "source" ? item.source ?? item.feed_title : part.name ? fieldValue(item,part.name) : part.text;
    const text=typeof v==="number"||typeof v==="string"||typeof v==="boolean"?String(v):"";
    write(html?escapeHtml(text):text);
  }
  for (let i=0;i<parts.length;i++) {
    if (parts[i].start) {
      const end = parts.findIndex((p,j)=> j>i && p.end);
      for (const item of items) for (let j=i+1;j<end;j++) render(parts[j],item);
      i=end;
    } else render(parts[i],items[0] ?? {});
  }
  return out;
}
