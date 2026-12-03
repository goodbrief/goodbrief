import { describe, expect, it } from "vitest";
import { buildRecapPresentationPolicy, compareRecapCandidates, validateFeedRecapPolicy } from "../feedRecapPolicy.js";

describe("source recap priority and placement", () => {
  it("defaults preserve existing presentation and reject invalid persisted values", () => {
    expect(validateFeedRecapPolicy({})).toBeNull();
    expect(buildRecapPresentationPolicy([{feed_id:"a"}])).toBe("");
    for (const value of [null, false, 2, "urgent", {}, []]) {
      expect(validateFeedRecapPolicy({recap_priority:value})).toContain("recap_priority");
      expect(validateFeedRecapPolicy({recap_placement:value})).toContain("recap_placement");
    }
    expect(validateFeedRecapPolicy({recap_priority:"high",recap_placement:"research"})).toBeNull();
  });
  it("protects older high-priority items before the combined cap without raising the cap", () => {
    const normal=Array.from({length:1001},(_,i)=>({id:String(i),published_at:"2026-10-16"}));
    const older={id:"priority",published_at:"2026-10-15",recap_priority:"high"};
    const selected=[...normal,older].sort(compareRecapCandidates).slice(0,1000);
    expect(selected).toHaveLength(1000);expect(selected[0]).toBe(older);
    expect([{id:"a",published_at:"2026-10-16"},{id:"b",published_at:"2026-10-16"}].sort(compareRecapCandidates)[0].id).toBe("b");
  });
  it("keeps news integration distinct from research with source IDs and no trust upgrade", () => {
    const policy=buildRecapPresentationPolicy([
      {feed_id:"x",feed_title:"Same name",recap_priority:"high",recap_placement:"topics"},
      {feed_id:"research",feed_title:"Same name",recap_priority:"high",recap_placement:"research"},
      {feed_id:"research",feed_title:"Same name",recap_priority:"high",recap_placement:"research"},
    ]);
    expect(policy).toContain('"source_id":"x"');
    expect(policy.match(/"source_id":"research"/g)).toHaveLength(1);
    expect(policy).toContain('"placement":"topics"');expect(policy).toContain('"placement":"research"');
    expect(policy).toContain("not factual trust");expect(policy).toContain("OUT of topical news");
    expect(policy).toContain("Omit the section");expect(policy).toContain("Do not manufacture updates");
    expect(policy).toContain("numbered citation");expect(policy).toContain("output language");
  });
});
