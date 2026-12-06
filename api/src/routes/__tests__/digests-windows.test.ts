vi.mock("../../adapters/registered.js", () => ({ adapters: [{ suppliedPhotos: { section: "sample_gallery", fallbackTitle: "Photo" } }] }));
import { describe, it, expect, vi } from "vitest";
import {
  normalizeCitations,
  getZurichTime,
  scheduleFiresNow,
  getPreviousScheduledFire,
  getLatestScheduledFire,
  getPeriodBounds,
  buildRecapSourcePredicate,
  hasCompletedEpisodeSummary,
  episodeRecapContext,
  buildFeedRecapFocusBlock,
  buildHighSignalSystemPrompt,
  parseSignalSelection,
  DEFAULT_SCHEDULES,
} from "../digests.js";

/**
 * Tier-1 CROWN coverage for the recap-window math in digests.ts.
 *
 * All timestamps are fixed UTC instants; nothing reads Date.now(). Zurich is
 * UTC+2 (CEST) in summer (e.g. June 2026) and UTC+1 (CET) in winter (January).
 * Expected ISO strings were hand-computed against the IANA Europe/Zurich rules.
 */

const DAY_MS = 86400000;
const HOUR_MS = 3600000;

describe("DEFAULT_SCHEDULES", () => {
  it("has morning at 07:00 daily and evening at 17:00 daily", () => {
    expect(DEFAULT_SCHEDULES.morning).toEqual({ hour: 7, days: [] });
    expect(DEFAULT_SCHEDULES.evening).toEqual({ hour: 17, days: [] });
  });
});

describe("getLatestScheduledFire", () => {
  it("does not invent a missing yesterday recap when autumn changes the current offset", () => {
    const alreadySent=new Date("2026-10-24T04:00:00Z");
    for(const tick of ["2026-10-25T00:05:00Z","2026-10-25T01:05:00Z","2026-10-25T02:05:00Z","2026-10-25T04:05:00Z"]){
      const slot=getLatestScheduledFire(new Date(tick),{hour:6,days:[]})!;
      expect(slot.fire.toISOString()).toBe(alreadySent.toISOString());
      expect(alreadySent.getTime()<slot.fire.getTime()).toBe(false);
      expect(slot).toMatchObject({date:"2026-10-24",dayIndex:6});
    }
    expect(getLatestScheduledFire(new Date("2026-10-25T05:05:00Z"),{hour:6,days:[]})?.fire.toISOString())
      .toBe("2026-10-25T05:00:00.000Z");
  });

  it("keeps the spring previous-day slot stable until today's real local hour",()=>{
    for(const tick of ["2026-03-29T00:05:00Z","2026-03-29T01:05:00Z","2026-03-29T03:05:00Z"]){
      expect(getLatestScheduledFire(new Date(tick),{hour:6,days:[]})?.fire.toISOString()).toBe("2026-03-28T05:00:00.000Z");
    }
    expect(getLatestScheduledFire(new Date("2026-03-29T04:05:00Z"),{hour:6,days:[]})?.fire.toISOString())
      .toBe("2026-03-29T04:00:00.000Z");
  });

  it("uses one slot for the repeated hour and catches up the missing hour",()=>{
    for(const tick of ["2026-10-25T00:05:00Z","2026-10-25T01:05:00Z","2026-10-25T02:05:00Z"]){
      expect(getLatestScheduledFire(new Date(tick),{hour:2,days:[]})?.fire.toISOString()).toBe("2026-10-25T00:00:00.000Z");
    }
    expect(getLatestScheduledFire(new Date("2026-03-29T00:59:00Z"),{hour:2,days:[]})?.date).toBe("2026-03-28");
    expect(getLatestScheduledFire(new Date("2026-03-29T01:05:00Z"),{hour:2,days:[]})?.fire.toISOString())
      .toBe("2026-03-29T01:00:00.000Z");
  });

  it("does not skip the spring transition date when walking from local midnight",()=>{
    const slot=getLatestScheduledFire(new Date("2026-03-29T22:30:00Z"),{hour:6,days:[]});
    expect(slot?.fire.toISOString()).toBe("2026-03-29T04:00:00.000Z");
    expect(slot?.date).toBe("2026-03-29");
  });

  it("resolves a previous weekly slot with that date's summer offset",()=>{
    expect(getLatestScheduledFire(new Date("2026-10-26T07:05:00Z"),{hour:9,days:[5]})?.fire.toISOString())
      .toBe("2026-10-23T07:00:00.000Z");
  });
  it("returns today's missed daily slot for an hourly retry", () => {
    const latest = getLatestScheduledFire(new Date("2026-06-12T07:05:00Z"), { hour: 8, days: [] });
    expect(latest?.fire.toISOString()).toBe("2026-06-12T06:00:00.000Z");
  });

  it("carries a missed weekly slot across days", () => {
    const latest = getLatestScheduledFire(new Date("2026-06-16T07:05:00Z"), { hour: 8, days: [1] });
    expect(latest?.fire.toISOString()).toBe("2026-06-15T06:00:00.000Z");
  });
});

describe("normalizeCitations", () => {
  it("returns falsy text unchanged", () => {
    expect(normalizeCitations("", new Set([1]))).toBe("");
    // Exercise the `if (!text) return text` guard with a non-string falsy value.
    expect(normalizeCitations(null, new Set([1]))).toBe(null);
  });

  it("upgrades a single [N] to [[N]] when N is a valid ref", () => {
    expect(normalizeCitations("See [1] for details", new Set([1]))).toBe(
      "See [[1]] for details",
    );
  });

  it("splits a [N, M] group into separated [[N]] [[M]] tokens", () => {
    expect(normalizeCitations("Both [1, 2] agree", new Set([1, 2]))).toBe(
      "Both [[1]] [[2]] agree",
    );
  });

  it("leaves the whole group alone when ANY number is not a valid ref", () => {
    // 1 is valid, 2 is not → the .every() gate fails → original text kept.
    expect(normalizeCitations("Mixed [1, 2] here", new Set([1]))).toBe(
      "Mixed [1, 2] here",
    );
  });

  it("leaves a year-like [2023] alone when 2023 is not a ref", () => {
    expect(normalizeCitations("In [2023] it changed", new Set([1, 2]))).toBe(
      "In [2023] it changed",
    );
  });

  it("upgrades [2023] only if 2023 is genuinely a valid ref number", () => {
    expect(normalizeCitations("ref [2023]", new Set([2023]))).toBe(
      "ref [[2023]]",
    );
  });

  it("unwraps a backtick-wrapped [N] and then upgrades it", () => {
    // Step 1 strips the backticks around `[346]`; step 2 upgrades to [[346]].
    expect(normalizeCitations("`[346]`", new Set([346]))).toBe("[[346]]");
  });

  it("unwraps backtick-wrapped already-double-bracketed [[5]]", () => {
    expect(normalizeCitations("`[[5]]`", new Set([5]))).toBe("[[5]]");
  });

  it("is idempotent on already-correct [[N]] tokens", () => {
    expect(normalizeCitations("done [[5]]", new Set([5]))).toBe("done [[5]]");
  });

  it("normalizes a three-number group when all are valid", () => {
    expect(normalizeCitations("trio [1,2,3]", new Set([1, 2, 3]))).toBe(
      "trio [[1]] [[2]] [[3]]",
    );
  });

  it("leaves non-citation text untouched", () => {
    expect(normalizeCitations("no refs here", new Set([1, 2]))).toBe(
      "no refs here",
    );
  });
});

describe("parseSignalSelection", () => {
  it("accepts an intentionally empty high-signal result", () => {
    expect(parseSignalSelection('{"keep":[]}', 3)).toEqual([]);
  });

  it("deduplicates indexes and drops invalid or out-of-range values", () => {
    expect(parseSignalSelection('{"keep":[2,2,0,4,1.5,1]}', 3)).toEqual([2, 1]);
  });

  it("accepts fenced JSON but rejects an untrusted response shape", () => {
    expect(parseSignalSelection('```json\n{"keep":[1]}\n```', 2)).toEqual([1]);
    expect(parseSignalSelection('{"items":[1]}', 2)).toBeNull();
    expect(parseSignalSelection('not json', 2)).toBeNull();
  });
});

describe("buildRecapSourcePredicate", () => {
  it("keeps Agent News New Cars galleries subject to source-type and per-feed inclusion", () => {
    const car = { feed_type: "agent_news", recap_section: "sample_gallery", include_in_recaps: true };
    expect(buildRecapSourcePredicate({ include_agent_news: true })(car)).toBe(true);
    expect(buildRecapSourcePredicate({ include_agent_news: false })(car)).toBe(false);
    expect(buildRecapSourcePredicate()({ ...car, include_in_recaps: false })).toBe(false);
  });
  it("keeps recap participation independent from All Articles visibility", () => {
    const allows = buildRecapSourcePredicate();
    expect(allows({ feed_type: "rss", exclude_from_all: true, include_in_recaps: true })).toBe(true);
    expect(allows({ feed_type: "rss", exclude_from_all: false, include_in_recaps: false })).toBe(false);
  });

  it("enforces type and participation filters for section feeds", () => {
    const allows = buildRecapSourcePredicate({ include_rss: false });
    expect(allows({ feed_type: "rss", recap_section: "photos", include_in_recaps: true })).toBe(false);
    expect(allows({ feed_type: "rss", recap_section: "photos", include_in_recaps: false })).toBe(false);
  });

  it("applies a bound type override only to eligible items", () => {
    const module = {key: "section", title: "Section", kind: "prose" as const, renderer: "prose_block" as const,
      inputs: {claim: "shared" as const, sources: {feed_ids: ["selected", "excluded"], exclude_feed_ids: ["excluded"]}, include_bound_feed_types: true}};
    const filters = {include_rss: false, include_stories: false};
    const item = {feed_id: "selected", feed_type: "rss"};
    const allows = buildRecapSourcePredicate(filters, undefined, [module]);
    expect(allows(item)).toBe(true);
    expect(allows({...item, feed_id: "excluded"})).toBe(false);
    expect(allows({...item, include_in_recaps: false})).toBe(false);
    expect(allows({...item, feed_type: "story"})).toBe(false);
    expect(buildRecapSourcePredicate(filters, ["podcast"], [module])(item)).toBe(false);
    expect(buildRecapSourcePredicate(filters, undefined, [{...module, enabled: false}])(item)).toBe(false);
  });

  it("enforces the custom X feed selection in the backend", () => {
    const allows = buildRecapSourcePredicate({ include_x: "custom", x_recap_feed_ids: ["chosen"] });
    expect(allows({ feed_type: "x", feed_id: "chosen", include_in_recaps: true })).toBe(true);
    expect(allows({ feed_type: "x", feed_id: "other", include_in_recaps: true })).toBe(false);
  });

  it("includes only completed episode summaries by default", () => {
    const allows = buildRecapSourcePredicate();
    expect(allows({ feed_type: "youtube", include_in_recaps: true, ai_summary: "Watched summary" })).toBe(true);
    expect(allows({ feed_type: "youtube", include_in_recaps: true, ai_summary: null })).toBe(false);
    expect(allows({ feed_type: "podcast", include_in_recaps: true, ai_summary: "Transcript recap", podcast_transcript_status: "complete" })).toBe(true);
    expect(allows({ feed_type: "podcast", include_in_recaps: true, ai_summary: null })).toBe(false);
  });

  it("includes only completed publication briefs and honors the global source switch", () => {
    const allows = buildRecapSourcePredicate();
    expect(allows({ feed_type: "publication", include_in_recaps: true, ai_summary: "Structured issue brief" })).toBe(true);
    expect(allows({ feed_type: "publication", include_in_recaps: true, ai_summary: null })).toBe(false);
    const disabled = buildRecapSourcePredicate({ include_publications: false });
    expect(disabled({ feed_type: "publication", include_in_recaps: true, ai_summary: "Structured issue brief" })).toBe(false);
  });

  it("does not treat a transcript or orphaned podcast summary as a completed episode recap", () => {
    expect(hasCompletedEpisodeSummary({ feed_type: "podcast", ai_summary: null, podcast_transcript_status: "complete" })).toBe(false);
    expect(hasCompletedEpisodeSummary({ feed_type: "podcast", ai_summary: "Summary write completed", podcast_transcript_status: "summarizing" })).toBe(false);
    expect(hasCompletedEpisodeSummary({ feed_type: "podcast", ai_summary: "Summary write completed", podcast_transcript_status: "complete" })).toBe(true);
  });

  it("allows explicit metadata-only episode announcements without bypassing source toggles", () => {
    const allows = buildRecapSourcePredicate({
      include_unprocessed_youtube: true,
      include_unprocessed_podcasts: true,
    });
    expect(allows({ feed_type: "youtube", include_in_recaps: true, ai_summary: null })).toBe(true);
    expect(allows({ feed_type: "podcast", include_in_recaps: true, ai_summary: null })).toBe(true);

    const youtubeOff = buildRecapSourcePredicate({ include_youtube: false, include_unprocessed_youtube: true });
    expect(youtubeOff({ feed_type: "youtube", include_in_recaps: true, ai_summary: null })).toBe(false);
  });
});

describe("episodeRecapContext", () => {
  it("preserves substantially more of a completed Episode Brief and normalizes markup", () => {
    const source = `<h2>Opening</h2>  ${"substantive insight ".repeat(400)}`;
    const context = episodeRecapContext(source);
    expect(context.length).toBeGreaterThan(5000);
    expect(context).toContain("Opening");
    expect(context).toContain("substantive insight ".repeat(399).trim());
    expect(context).not.toContain("<h2>");
  });

  it("does not pad short summaries", () => {
    expect(episodeRecapContext("<p>Short recap</p>")).toBe("Short recap");
  });
});

describe("buildFeedRecapFocusBlock", () => {
  it("deduplicates represented feeds and normalizes their custom focus", () => {
    const block = buildFeedRecapFocusBlock([
      { feed_id: "local", feed_title: "Local News", recap_prompt: "  Track zoning\n decisions and tax changes.  " },
      { feed_id: "local", feed_title: "Local News", recap_prompt: "duplicate should not appear" },
      { feed_id: "tech", feed_title: "Tech", recap_prompt: "" },
    ]);
    expect(block).toContain('"Local News": Track zoning decisions and tax changes.');
    expect(block).not.toContain("duplicate should not appear");
    expect(block).not.toContain('"Tech"');
  });

  it("returns no prompt overhead when represented feeds have no custom focus", () => {
    expect(buildFeedRecapFocusBlock([{ feed_id: "plain", feed_title: "Plain" }])).toBe("");
  });
});

describe("buildHighSignalSystemPrompt", () => {
  it("shows the canonical generic policy when the user has no override", () => {
    const prompt = buildHighSignalSystemPrompt();
    expect(prompt).toContain("ruthless news-signal detector");
    expect(prompt).toContain("routine crime briefs");
  });

  it("uses a custom generic policy while preserving feed-specific precedence", () => {
    const prompt = buildHighSignalSystemPrompt("Keep only developments with direct financial impact.");
    expect(prompt).toContain("Keep only developments with direct financial impact.");
    expect(prompt).not.toContain("routine crime briefs");
    expect(prompt).toContain("source-specific focus");
    expect(prompt).toContain("primary definition of signal");
  });
});

describe("getZurichTime", () => {
  it("summer 05:00Z → 07:00 Zurich, +02:00, Thursday", () => {
    const t = getZurichTime(new Date("2026-06-11T05:00:00Z"));
    expect(t.zurichHour).toBe(7);
    expect(t.zurichOffsetStr).toBe("+02:00");
    expect(t.zurichDate).toBe("2026-06-11");
    expect(t.zurichDayIndex).toBe(4); // Thursday
  });

  it("summer 15:00Z → 17:00 Zurich, +02:00", () => {
    const t = getZurichTime(new Date("2026-06-11T15:00:00Z"));
    expect(t.zurichHour).toBe(17);
    expect(t.zurichOffsetStr).toBe("+02:00");
    expect(t.zurichDate).toBe("2026-06-11");
    expect(t.zurichDayIndex).toBe(4);
  });

  it("winter 06:00Z → 07:00 Zurich, +01:00", () => {
    const t = getZurichTime(new Date("2026-01-15T06:00:00Z"));
    expect(t.zurichHour).toBe(7);
    expect(t.zurichOffsetStr).toBe("+01:00");
    expect(t.zurichDate).toBe("2026-01-15");
    expect(t.zurichDayIndex).toBe(4); // Thursday
  });

  it("maps Saturday and Sunday day indices correctly", () => {
    expect(getZurichTime(new Date("2026-06-13T05:00:00Z")).zurichDayIndex).toBe(6); // Sat
    expect(getZurichTime(new Date("2026-06-14T05:00:00Z")).zurichDayIndex).toBe(0); // Sun
  });
});

describe("scheduleFiresNow", () => {
  it("daily schedule fires when the hour matches, any day", () => {
    expect(scheduleFiresNow({ hour: 7, days: [] }, 7, 4)).toBe(true);
    expect(scheduleFiresNow({ hour: 7, days: [] }, 7, 0)).toBe(true);
  });

  it("does not fire when the hour does not match", () => {
    expect(scheduleFiresNow({ hour: 7, days: [] }, 8, 4)).toBe(false);
  });

  it("weekly schedule fires only on listed days", () => {
    expect(scheduleFiresNow({ hour: 9, days: [1, 3, 5] }, 9, 5)).toBe(true);
    expect(scheduleFiresNow({ hour: 9, days: [1, 3, 5] }, 9, 6)).toBe(false);
  });

  it("weekly schedule does not fire on a listed day if the hour is wrong", () => {
    expect(scheduleFiresNow({ hour: 9, days: [1, 3, 5] }, 10, 1)).toBe(false);
  });
});

describe("getPreviousScheduledFire", () => {
  it.each([
    ["2026-10-25T05:00:00Z","2026-10-24T04:00:00.000Z"],
    ["2026-03-29T04:00:00Z","2026-03-28T05:00:00.000Z"],
  ])("walks one calendar day from %s rather than 24 elapsed hours",(now,previous)=>{
    expect(getPreviousScheduledFire(new Date(now),6,[])?.toISOString()).toBe(previous);
  });
  it("daily schedule (empty days) returns exactly 24h earlier", () => {
    const now = new Date("2026-06-11T05:00:00Z"); // Thu 07:00 Zurich
    const prev = getPreviousScheduledFire(now, 7, []);
    expect(prev).not.toBeNull();
    expect(prev!.getTime()).toBe(now.getTime() - DAY_MS);
  });

  it("weekly Thursday-only walks back exactly 7 days", () => {
    // periodEnd is Thursday 07:00 Zurich; the only matching prior day is the
    // previous Thursday → 7 calendar days back.
    const now = new Date("2026-06-11T05:00:00Z"); // Thursday
    const prev = getPreviousScheduledFire(now, 7, [4]);
    expect(prev).not.toBeNull();
    expect(prev!.getTime()).toBe(now.getTime() - 7 * DAY_MS);
  });

  it("Tue/Thu schedule from Thursday returns the previous Tuesday (2 days back)", () => {
    const now = new Date("2026-06-11T15:00:00Z"); // Thursday 17:00 Zurich
    const prev = getPreviousScheduledFire(now, 17, [2, 4]);
    expect(prev).not.toBeNull();
    expect(prev!.getTime()).toBe(now.getTime() - 2 * DAY_MS);
  });
});

describe("getPeriodBounds — morning/evening pairing", () => {
  it.each([
    ["2026-10-25","2026-10-24T15:00:00.000Z","2026-10-25T05:00:00.000Z",14],
    ["2026-03-29","2026-03-28T16:00:00.000Z","2026-03-29T04:00:00.000Z",12],
  ])("pairs yesterday evening and today's morning across DST on %s",(date,start,end,hours)=>{
    const bounds=getPeriodBounds(date,6,"morning",{evening:{enabled:true,schedule:{hour:17,days:[]}}});
    expect(bounds.periodStart.toISOString()).toBe(start);
    expect(bounds.periodEnd.toISOString()).toBe(end);
    expect(bounds.lookbackHours).toBe(hours);
  });

  it("resolves the morning partner separately when the same day crosses the repeated hour",()=>{
    const bounds=getPeriodBounds("2026-10-25",17,"evening",{morning:{schedule:{hour:2,days:[]}}});
    expect(bounds.periodStart.toISOString()).toBe("2026-10-25T00:00:00.000Z");
    expect(bounds.periodEnd.toISOString()).toBe("2026-10-25T16:00:00.000Z");
    expect(bounds.lookbackHours).toBe(16);
  });

  it.each([
    ["2026-10-25","2026-10-24T04:00:00.000Z",25],
    ["2026-03-29","2026-03-28T05:00:00.000Z",23],
  ])("covers a full local day when the partner is disabled on %s",(date,start,hours)=>{
    const bounds=getPeriodBounds(date,6,"morning",{evening:{enabled:false}});
    expect(bounds.periodStart.toISOString()).toBe(start);
    expect(bounds.lookbackHours).toBe(hours);
  });

  it("morning default: paired with daily evening → 14h window (evening→morning)", () => {
    // evening 17:00, morning 07:00 → 24 - 17 + 7 = 14h.
    const userRecaps = {
      evening: { enabled: true, schedule: { hour: 17, days: [] } },
    };
    const b = getPeriodBounds("2026-06-11", 7, "morning", userRecaps);
    expect(b.lookbackHours).toBe(14);
    expect(b.periodEnd.toISOString()).toBe("2026-06-11T05:00:00.000Z");
    expect(b.periodStart.toISOString()).toBe("2026-06-10T15:00:00.000Z");
  });

  it("evening default: paired with daily morning → 10h window (morning→evening)", () => {
    // schedHour - morningHour = 17 - 7 = 10h; start anchored at morning 07:00.
    const userRecaps = {
      morning: { enabled: true, schedule: { hour: 7, days: [] } },
    };
    const b = getPeriodBounds("2026-06-11", 17, "evening", userRecaps);
    expect(b.lookbackHours).toBe(10);
    expect(b.periodEnd.toISOString()).toBe("2026-06-11T15:00:00.000Z");
    expect(b.periodStart.toISOString()).toBe("2026-06-11T05:00:00.000Z");
  });

  it("morning weekend-skip: evening (Mon–Fri) did NOT fire Sunday → morning covers 24h", () => {
    // Monday morning; yesterdayIndex = Sunday(0); evening days [1..5] exclude 0
    // → partner skipped → active recap extends to a full 24h window.
    const userRecaps = {
      evening: { enabled: true, schedule: { hour: 17, days: [1, 2, 3, 4, 5] } },
    };
    const b = getPeriodBounds("2026-06-15", 7, "morning", userRecaps);
    expect(b.lookbackHours).toBe(24);
    expect(b.periodEnd.toISOString()).toBe("2026-06-15T05:00:00.000Z");
    expect(b.periodStart.toISOString()).toBe("2026-06-14T05:00:00.000Z");
  });

  it("morning disabled-partner: evening disabled → morning covers 24h", () => {
    const userRecaps = {
      evening: { enabled: false, schedule: { hour: 17, days: [] } },
    };
    const b = getPeriodBounds("2026-06-11", 7, "morning", userRecaps);
    expect(b.lookbackHours).toBe(24);
    expect(b.periodEnd.toISOString()).toBe("2026-06-11T05:00:00.000Z");
    expect(b.periodStart.toISOString()).toBe("2026-06-10T05:00:00.000Z");
  });

  it("evening disabled-partner: morning disabled → evening covers 24h", () => {
    const userRecaps = {
      morning: { enabled: false, schedule: { hour: 7, days: [] } },
    };
    const b = getPeriodBounds("2026-06-11", 17, "evening", userRecaps);
    expect(b.lookbackHours).toBe(24);
    expect(b.periodEnd.toISOString()).toBe("2026-06-11T15:00:00.000Z");
    expect(b.periodStart.toISOString()).toBe("2026-06-10T15:00:00.000Z");
  });
});

describe("getPeriodBounds — since_last_run periodMode", () => {
  it("uses 25 hours across autumn in since_last_run mode",()=>{
    const bounds=getPeriodBounds("2026-10-25",6,"morning",{morning:{periodMode:"since_last_run",schedule:{hour:6,days:[]}}});
    expect(bounds.periodStart.toISOString()).toBe("2026-10-24T04:00:00.000Z");
    expect(bounds.lookbackHours).toBe(25);
  });

  it("morning since_last_run (daily) → 24h back to previous fire", () => {
    const userRecaps = {
      morning: { periodMode: "since_last_run", schedule: { hour: 7, days: [] } },
    };
    const b = getPeriodBounds("2026-06-11", 7, "morning", userRecaps);
    expect(b.lookbackHours).toBe(24);
    expect(b.periodEnd.toISOString()).toBe("2026-06-11T05:00:00.000Z");
    expect(b.periodStart.toISOString()).toBe("2026-06-10T05:00:00.000Z");
  });

  it("evening since_last_run (Tue/Thu weekly) → 48h back to previous Tuesday", () => {
    const userRecaps = {
      evening: {
        periodMode: "since_last_run",
        schedule: { hour: 17, days: [2, 4] },
      },
    };
    const b = getPeriodBounds("2026-06-11", 17, "evening", userRecaps);
    expect(b.lookbackHours).toBe(48);
    expect(b.periodEnd.toISOString()).toBe("2026-06-11T15:00:00.000Z");
    expect(b.periodStart.toISOString()).toBe("2026-06-09T15:00:00.000Z");
    // periodStart is exactly the previous-fire instant returned by the walk-back.
    expect(b.periodEnd.getTime() - b.periodStart.getTime()).toBe(48 * HOUR_MS);
  });
});

describe("getPeriodBounds — recurring (non morning/evening) recaps", () => {
  it.each([
    ["2026-10-26","2026-10-19T07:00:00.000Z",169],
    ["2026-03-30","2026-03-23T08:00:00.000Z",167],
  ])("preserves weekly calendar boundaries across DST on %s",(date,start,hours)=>{
    const bounds=getPeriodBounds(date,9,"sample_weekly",{sample_weekly:{schedule:{days:[1]}}});
    expect(bounds.periodStart.toISOString()).toBe(start);
    expect(bounds.lookbackHours).toBe(hours);
  });

  it("weekly Monday recap looks back to the previous Monday fire (168h)", () => {
    // sample_weekly fires Mondays; from Monday 2026-06-15 09:00 the previous
    // fire is Monday 2026-06-08 09:00 → 7 days = 168h.
    const userRecaps = {
      sample_weekly: { schedule: { days: [1] } },
    };
    const b = getPeriodBounds(
      "2026-06-15",
      9,
      "sample_weekly",
      userRecaps,
    );
    expect(b.lookbackHours).toBe(168);
    expect(b.periodEnd.toISOString()).toBe("2026-06-15T07:00:00.000Z");
    expect(b.periodStart.toISOString()).toBe("2026-06-08T07:00:00.000Z");
  });
});

describe("Followed story recap participation",()=>{
  it("requires both global and per-story inclusion, independently of RSS",()=>{
    const report={feed_type:"story",include_in_recaps:true};
    expect(buildRecapSourcePredicate({include_rss:false})(report)).toBe(true);
    expect(buildRecapSourcePredicate({include_stories:false})(report)).toBe(false);
    expect(buildRecapSourcePredicate()({...report,include_in_recaps:false})).toBe(false);
    expect(buildRecapSourcePredicate({include_stories:false})({...report,recap_section:"Research"})).toBe(false);
  });
});
describe("Agent News recap participation", () => {
  it("is independently controlled, never accidentally follows the RSS switch", () => {
    const report = { feed_type: "agent_news", include_in_recaps: true };
    expect(buildRecapSourcePredicate({ include_rss: false })(report)).toBe(true);
    expect(buildRecapSourcePredicate({ include_agent_news: false })(report)).toBe(false);
    expect(buildRecapSourcePredicate()({ ...report, include_in_recaps: false })).toBe(false);
  });
});
