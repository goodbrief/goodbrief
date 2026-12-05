import { parseNumber } from "../coerce.js";
import { limits } from "../limits.js";
import { malformed } from "./classifieds.js";
import type { Params, Row } from "./types.js";

type Part = Params["specLine"]["part"];
const fuels = new Set(["Benzin", "Diesel", "Elektro", "Hybrid", "Wasserstoff", "Autogas", "Erdgas"]);

// A closed, whole-label grammar. Collapsing whitespace before matching keeps
// the optional prefix and suffix independent of the length of a whitespace run.
export function euroClass(label: unknown): string | null {
  if (typeof label !== "string" || label.length > limits.value) return null;
  const normalized = label.trim().replace(/\s+/gu, " ");
  const match = /^(?:Schadstoffklasse )?Euro ?([1-7])(?:([a-e])(?: ?[-‐‑–] ?(TEMP))?)?$/i.exec(normalized);
  if (!match) return null;
  return "Euro " + match[1] + (match[2]?.toLowerCase() ?? "") + (match[3] ? "-TEMP" : "");
}

// Parse complete tokens. A comma between digits belongs to a decimal number.
// Consumption here is litres/100 km and CO2 is grams/km. Never combine unlike units.
export function specLine(p: Params["specLine"], row: Row) {
  const raw = row[p.field];
  if (typeof raw !== "string") return null;
  const tokens = raw.split(/,\s+|,(?!\d)|(?<!\d),|;\s*/, 17);
  if (tokens.length > 16) return malformed;
  const values = new Map<Part, number | string>();
  function set(key: Part, value: number | string | undefined) {
    if (value === undefined || values.has(key)) return false;
    values.set(key, value);
    return true;
  }
  for (const token of tokens) {
    const s = token.trim();
    const pair = /^([\d.,]+) kW \(([\d.,]+) PS\)$/.exec(s);
    const measurement = /^([\d.,]+)\s+(km|PS|kW|l\/100 km|g CO[₂2]\/km)(?: \(komb\.\))?$/.exec(s);
    let valid: boolean;
    if (pair) {
      valid = set("powerKW", parseNumber(pair[1], "de-DE")) && set("powerPS", parseNumber(pair[2], "de-DE"));
    } else if (measurement) {
      const units: Record<string, Part> = { km: "km", PS: "powerPS", kW: "powerKW", "l/100 km": "consumption",
        "g CO₂/km": "co2", "g CO2/km": "co2" };
      valid = set(units[measurement[2]], parseNumber(measurement[1], "de-DE"));
    } else if (/^(?:EZ )?(?:0?[1-9]|1[0-2])\/\d{4}$/.test(s)) {
      valid = set("registration", s);
    } else if (fuels.has(s)) {
      valid = set("fuel", s);
    } else if (/^CO[₂2]-Klasse [A-G](?: \(komb\.\))?$/.test(s) || euroClass(s) !== null) {
      valid = set("emissionClass", s);
    } else return malformed;
    if (!valid) return malformed;
  }
  return values.get(p.part) ?? null;
}
