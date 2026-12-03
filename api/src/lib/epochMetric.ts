import { safeFetch } from "./ssrf.js";

export const EPOCH_SITES_URL = "https://epoch.ai/data/data_centers/data_centers.csv";
export const EPOCH_TIMELINES_URL = "https://epoch.ai/data/data_centers/data_center_timelines.csv";
export const EPOCH_DIMENSIONS = ["EU27", "Switzerland", "United States", "China", "United Kingdom", "Rest of World"];
const EU27 = new Set("Austria|Belgium|Bulgaria|Croatia|Cyprus|Czechia|Czech Republic|Denmark|Estonia|Finland|France|Germany|Greece|Hungary|Ireland|Italy|Latvia|Lithuania|Luxembourg|Malta|Netherlands|Poland|Portugal|Romania|Slovakia|Slovenia|Spain|Sweden".split("|"));

// RFC 4180: Epoch source/notes fields contain commas, quoted newlines and
// doubled quotes. Reject malformed rows rather than silently shifting fields.
export function parseEpochCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (c === "," || c === "\n")) {
      row.push(field.replace(/\r$/, "")); field = "";
      if (c === "\n") { if (row.some(Boolean)) rows.push(row); row = []; }
    } else field += c;
  }
  if (quoted) throw new Error("Epoch CSV has an unterminated quoted field");
  if (field || row.length) { row.push(field.replace(/\r$/, "")); rows.push(row); }
  const header = rows.shift()?.map(s => s.replace(/^\uFEFF/, ""));
  if (!header?.length || rows.length === 0) throw new Error("Epoch CSV is empty");
  return rows.map(r => {
    if (r.length !== header.length) throw new Error("Epoch CSV column count changed");
    return Object.fromEntries(header.map((h, i) => [h, r[i]]));
  });
}

function requireColumns(rows: Record<string, string>[], columns: string[]) {
  if (columns.some(c => !(c in rows[0]))) throw new Error(`Epoch CSV schema changed: expected ${columns.join(", ")}`);
}

export function aggregateEpochITPower(sitesCsv: string, timelinesCsv: string, asOf: string) {
  const sites = parseEpochCsv(sitesCsv), timelines = parseEpochCsv(timelinesCsv);
  requireColumns(sites, ["Name", "Country"]);
  requireColumns(timelines, ["Data center", "Date", "IT power (MW)", "Buildings operational"]);
  const countries = new Map<string, string>();
  for (const site of sites) {
    if (!site.Name || !site.Country || countries.has(site.Name)) throw new Error("Epoch site identifiers/countries are incomplete or duplicated");
    countries.set(site.Name, site.Country);
  }
  const latest = new Map<string, Record<string, string>>();
  for (const row of timelines) {
    const date = row.Date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))) throw new Error("Epoch timeline has an invalid date");
    if (!countries.has(row["Data center"])) throw new Error("Epoch timeline references an unknown site");
    if (date > asOf) continue; // no planned future capacity
    const previous = latest.get(row["Data center"]);
    if (previous?.Date === date && (previous["IT power (MW)"] !== row["IT power (MW)"] || previous["Buildings operational"] !== row["Buildings operational"])) throw new Error("Epoch has conflicting observations for one site/date");
    if (!previous || date > previous.Date) latest.set(row["Data center"], row);
  }
  if (!latest.size) throw new Error("Epoch has no dated observations for this period");
  const totals = Object.fromEntries(EPOCH_DIMENSIONS.map(d => [d, 0]));
  let operationalSites = 0;
  for (const [name, row] of latest) {
    const power = Number(row["IT power (MW)"]), buildings = Number(row["Buildings operational"]);
    if (!row["IT power (MW)"].trim() || !row["Buildings operational"].trim() || !Number.isFinite(power) || !Number.isFinite(buildings) || power < 0 || buildings < 0) throw new Error("Epoch has missing or invalid operational power data");
    if (buildings === 0 || power === 0) continue;
    operationalSites++;
    const country = countries.get(name)!;
    const dimension = EU27.has(country) ? "EU27" : EPOCH_DIMENSIONS.includes(country) ? country : "Rest of World";
    totals[dimension] += power / 1000;
  }
  if (!operationalSites) throw new Error("Epoch unexpectedly contains no operational capacity");
  for (const d of EPOCH_DIMENSIONS) totals[d] = Number(totals[d].toFixed(8));
  return { totals, operationalSites, sites: sites.length, observationDate: [...latest.values()].map(r => r.Date).sort().at(-1)! };
}

export async function fetchEpochITPower(now = new Date()) {
  const csvs = await Promise.all([EPOCH_SITES_URL, EPOCH_TIMELINES_URL].map(async url => {
    const response = await safeFetch(url, { timeoutMs: 25_000, maxBytes: 10 * 1024 * 1024 });
    if (!response.ok) throw new Error(`Epoch download failed (HTTP ${response.status})`);
    return response.text();
  }));
  return aggregateEpochITPower(csvs[0], csvs[1], now.toISOString().slice(0, 10));
}
