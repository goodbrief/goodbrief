import { describe, expect, it } from "vitest";
import { validateXConfig, xSyncDue, xNewsWindow } from "../xPolicy.js";

describe("X polling and explicitly bounded News coverage", () => {
  const config = { x_polling: { frequency: "twice_daily", hours: [5,17] } };
  it("keeps legacy cadence but supports manual-only and explicit hourly slots", () => {
    expect(xSyncDue({}, new Date("2026-11-06T10:00Z"))).toBe(true);
    expect(xSyncDue({ x_polling: { frequency:"manual" } },new Date())).toBe(false);
    expect(xSyncDue({},new Date("2026-11-06T10:50Z"),"2026-11-06T10:01Z")).toBe(false);
  });
  it("catches up both daily slots, without rerunning the morning slot hourly", () => {
    expect(xSyncDue(config,new Date("2026-11-06T04:00Z"),"2026-11-05T16:02Z")).toBe(true);
    expect(xSyncDue(config,new Date("2026-11-06T10:00Z"),"2026-11-06T04:02Z")).toBe(false);
    expect(xSyncDue(config,new Date("2026-11-06T16:00Z"),"2026-11-06T04:02Z")).toBe(true);
    expect(xSyncDue(config,new Date("2026-11-06T18:00Z"),"2026-11-06T16:02Z")).toBe(false);
    expect(xSyncDue(config,new Date("2026-11-06T18:00Z"),"2026-11-05T16:02Z")).toBe(true);
  });
  it("uses Zurich summer time and suppresses duplicate DST slots", () => {
    expect(xSyncDue(config,new Date("2026-07-06T03:00Z"),"2026-07-05T15:02Z")).toBe(true);
    const daily = { x_polling:{frequency:"daily",hours:[2]} };
    expect(xSyncDue(daily,new Date("2026-10-25T01:00Z"),"2026-10-25T00:01Z")).toBe(false);
  });
  it.each([
    { x_polling:{frequency:"daily",hours:[24]} }, {x_polling:{frequency:"twice_daily",hours:[5,5]}},
    { x_polling:{frequency:"weekly"} }, {news_freshness:"magic"}, {max_results:1000}, {news_posts_per_story:11},
    {x_news_state:{}}, {x_last_success_at:"2099-01-01"},
  ])("rejects malformed settings and client-written cursors", invalid => expect(validateXConfig(invalid)).not.toBeNull());
  it("accepts frequency-only defaults, valid overrides and internal state at runtime", () => {
    expect(validateXConfig(config)).toBeNull();
    expect(validateXConfig({x_polling:{frequency:"daily"},news_freshness:"recent",max_results:50})).toBeNull();
    expect(validateXConfig({x_news_state:{}},{})).toBeNull();
    expect(validateXConfig({x_polling:{frequency:"invalid"},paused:true},{paused:true})).toBeNull(); // stopping must always remain available
  });
  it("preserves seven-day coverage by default and for first use/query changes", () => {
    const now = new Date("2026-11-06T08:00Z");
    expect(xNewsWindow({ news_query:"AI" },now).hours).toBe(168);
    const first = xNewsWindow({news_query:"AI",news_freshness:"recent"},now);
    expect(first.hours).toBe(168);
    expect(xNewsWindow({news_query:"different",news_freshness:"recent",x_news_state:first.state},now).hours).toBe(168);
  });
  it("overlaps recent scans, expands after downtime and refreshes full coverage weekly", () => {
    const first = xNewsWindow({news_query:"AI",news_freshness:"recent"},new Date("2026-11-01T08:00Z"));
    const cfg = {news_query:"AI",news_freshness:"recent",x_news_state:first.state};
    expect(xNewsWindow(cfg,new Date("2026-11-01T20:00Z")).hours).toBe(48);
    expect(xNewsWindow(cfg,new Date("2026-11-04T08:00Z")).hours).toBe(78);
    expect(xNewsWindow(cfg,new Date("2026-11-08T08:00Z")).hours).toBe(168);
  });
});
