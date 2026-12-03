import { describe, expect, it } from "vitest";
import { aggregateEpochITPower, parseEpochCsv } from "../epochMetric.js";

const sites = 'Name,Country,Notes\r\n"US, campus",United States,"a note\nwith ""quotes"""\r\nEU,Portugal,\r\nUK,United Kingdom,\r\nNO,Norway,\r\nCN,China,\r\nCH,Switzerland,\r\n';
const timeline = 'Data center,Date,Buildings operational,IT power (MW),Power (MW)\n"US, campus",2026-08-01,1,100,140\n"US, campus",2026-09-01,2,200,280\n"US, campus",2027-01-01,4,900,1200\nEU,2026-08-01,1,33,40\nUK,2026-08-01,1,88,100\nNO,2026-08-01,1,42,50\nCN,2026-08-01,1,631.8,700\nCH,2026-08-01,0,25,30\n';

describe("Epoch IT power adapter", () => {
  it("parses quoted commas, newlines and escaped quotes without shifting columns", () => {
    expect(parseEpochCsv(sites)[0]).toEqual({ Name: "US, campus", Country: "United States", Notes: 'a note\nwith "quotes"' });
  });
  it("uses latest dated IT power, never facility power, future plans or non-operational capacity", () => {
    expect(aggregateEpochITPower(sites, timeline, "2026-09-08")).toEqual({
      totals: { EU27: .033, Switzerland: 0, "United States": .2, China: .6318, "United Kingdom": .088, "Rest of World": .042 },
      observationDate: "2026-09-01", operationalSites: 5, sites: 6,
    });
  });
  it("can reconstruct an earlier observation without leaking future capacity", () => {
    expect(aggregateEpochITPower(sites, timeline, "2026-08-02").totals["United States"]).toBe(.1);
  });
  it("rejects changed schema and missing numbers instead of recording false zeroes", () => {
    expect(() => aggregateEpochITPower(sites, timeline.replace("IT power (MW)", "Other power"), "2026-09-08")).toThrow("schema");
    expect(() => aggregateEpochITPower(sites, timeline.replace(",2,200,", ",2,,"), "2026-09-08")).toThrow("missing");
    expect(() => parseEpochCsv('a,b\n"unfinished')).toThrow("unterminated");
  });
  it("rejects conflicting same-date observations", () => {
    expect(() => aggregateEpochITPower(sites, timeline+'EU,2026-08-01,1,77,99\n', "2026-09-08")).toThrow("conflicting");
  });
});
