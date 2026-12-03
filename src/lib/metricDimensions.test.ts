import { describe, expect, it } from "vitest";
import { parseMetricDimensions } from "./metricDimensions";

describe("parseMetricDimensions", () => {
  it("trims, deduplicates, removes blanks, and caps comparison series", () => {
    expect(parseMetricDimensions(" EU27, United States, EU27, , UK, China, India, Japan, Canada, Brazil, Australia"))
      .toEqual(["EU27", "United States", "UK", "China", "India", "Japan", "Canada", "Brazil"]);
  });
});
