import type { Pool } from "pg";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { readFileSync } from "node:fs";
const url = process.env.MCP_TEST_DATABASE_URL;
const state = vi.hoisted(() => ({ pool: null as Pool | null }));
vi.mock("../db.js", () => ({ queryRows: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows }));
import { fetchRecapCandidates, RECAP_CANDIDATES_SQL } from "../recapCandidates.js";

describe.skipIf(!url)("readiness-aware recap candidates against real PostgreSQL", () => {
  useBaselineDatabase(url, db => { state.pool = db; });
  beforeAll(async () => {
    await state.pool.query("INSERT INTO profiles(user_id) VALUES ('alice'), ('bob')");
    for (const type of ["rss", "newsletter", "x", "crawler", "agent_news", "story", "publication", "youtube", "podcast"]) {
      await state.pool.query("INSERT INTO feeds(user_id,feed_type,title,url,include_in_recaps) VALUES('alice',$1,$1,'https://example.test/'||$1,true)", [type]);
    }
    await state.pool.query("INSERT INTO feeds(user_id,feed_type,title,url,include_in_recaps,recap_signal_only) VALUES('alice','publication','signal','https://example.test/signal',true,true),('alice','publication','high','https://example.test/high',true,false)");
    await state.pool.query("UPDATE feeds SET recap_priority='high' WHERE title='high'");
  });
  const start = new Date("2026-10-29T16:00:00Z"), end = new Date("2026-10-30T05:00:00Z");
  async function add(title: string, feed: string, created: string, published: string, ready: string | null = null, summary: string | null = "Complete brief", user = "alice") {
    const result = await state.pool.query(`INSERT INTO articles(user_id,feed_id,title,url,published_at,created_at,ai_summary,recap_ready_at) SELECT $2,id,$1,'https://example.test/'||$1,$4,$5,$6,$7 FROM feeds WHERE title=$3 RETURNING id,feed_id`, [title,user,feed,published,created,summary,ready]);
    const { id, feed_id } = result.rows[0];
    if (feed === "podcast") await state.pool.query("INSERT INTO podcast_transcripts(article_id,user_id,status,feed_id,audio_url) VALUES($1,$2,'complete',$3,'https://example.test/audio')", [id,user,feed_id]);
    return id;
  }
  it("admits the Swissquote case and old monthly issues without changing publication dates", async () => {
    await add("swissquote", "publication", "2026-10-29T19:02Z", "2026-10-23T00:00Z", "2026-10-29T19:40Z");
    await add("monthly", "publication", "2026-10-29T20:00Z", "2026-09-01T00:00Z", "2026-10-29T21:00Z");
    const rows = await fetchRecapCandidates("alice", start, end, false, 1000);
    expect(rows.map(r => r.title)).toEqual(expect.arrayContaining(["swissquote", "monthly"]));
    expect(rows.find(r => r.title === "swissquote").published_at.toISOString()).toBe("2026-10-23T00:00:00.000Z");
  });
  it("recovers delayed publication, YouTube and podcast summaries, once per window", async () => {
    for (const type of ["publication", "youtube", "podcast"]) {
      await add(`late-${type}`, type, "2026-10-20T10:00Z", "2026-09-01T00:00Z", "2026-10-29T22:00Z");
    }
    const rows = await fetchRecapCandidates("alice", start, end, false, 1000);
    for (const type of ["publication", "youtube", "podcast"]) expect(rows.some(r => r.title === `late-${type}`)).toBe(true);
    expect(rows.filter(r => r.title === "swissquote")).toHaveLength(1); // arrival + ready UNION
    const next = await fetchRecapCandidates("alice", end, new Date("2026-10-30T16:00Z"), false, 1000);
    expect(next).toEqual([]);
  });
  it("keeps ordinary source eligibility stable at arrival and rejects ancient backfills", async () => {
    for (const type of ["rss", "newsletter", "x", "crawler", "agent_news", "story"]) {
      await add(`near-limit-${type}`, type, "2026-10-29T19:02Z", "2026-10-23T00:00Z");
      await add(`archive-${type}`, type, "2026-10-29T19:02Z", "2026-09-01T00:00Z");
      await add(`old-arrival-${type}`, type, "2026-10-20T10:00Z", "2026-10-20T10:00Z", "2026-10-29T22:00Z");
    }
    const ids = (await fetchRecapCandidates("alice", start, end, false, 1000)).map(r => r.title);
    for (const type of ["rss", "newsletter", "x", "crawler", "agent_news", "story"]) {
      expect(ids).toContain(`near-limit-${type}`);
      expect(ids).not.toContain(`archive-${type}`);
      expect(ids).not.toContain(`old-arrival-${type}`); // generic summary refresh != media arrival
    }
    expect(RECAP_CANDIDATES_SQL).not.toMatch(/NOW\(\)/i);
  });
  it("honors owner, signal pools, end boundaries and pre-limit priority", async () => {
    await add("other-owner", "publication", "2026-10-29T20:00Z", "2026-10-01T00:00Z", "2026-10-29T21:00Z", "brief", "bob");
    await add("other-feed-owner", "rss", "2026-10-20T00:00Z", "2026-10-20T00:00Z", "2026-10-29T21:00Z", "brief", "bob");
    await add("boundary", "publication", "2026-10-20T00:00Z", "2026-10-01T00:00Z", end.toISOString());
    await add("signal-only", "signal", "2026-10-20T00:00Z", "2026-10-01T00:00Z", "2026-10-29T21:00Z");
    await add("priority", "high", "2026-10-20T00:00Z", "2026-09-01T00:00Z", "2026-10-29T21:00Z");
    const rows = await fetchRecapCandidates("alice", start, end, false, 1000);
    expect(rows.map(r => r.title)).not.toEqual(expect.arrayContaining(["other-owner", "boundary", "signal-only"]));
    expect(rows.some(r => ["other-owner", "other-feed-owner", "boundary", "signal-only"].includes(r.title))).toBe(false);
    expect((await fetchRecapCandidates("alice", start, end, false, 1))[0].title).toBe("priority");
    expect((await fetchRecapCandidates("alice", start, end, true, 100)).map(r => r.title)).toEqual(["signal-only"]);
    expect((await fetchRecapCandidates("alice", end, new Date("2026-10-30T16:00Z"), false, 100)).map(r => r.title)).toContain("boundary");
  });
  it("does not leak a post-cutoff summary through its earlier arrival window", async () => {
    await add("future-summary", "publication", "2026-10-29T22:00Z", "2026-10-01T00:00Z", "2026-10-30T05:01Z");
    expect((await fetchRecapCandidates("alice", start, end, false, 1000)).some(r => r.title === "future-summary")).toBe(false);
    expect((await fetchRecapCandidates("alice", end, new Date("2026-10-30T16:00Z"), false, 1000)).some(r => r.title === "future-summary")).toBe(true);
  });
  it("can use both owner/time indexes without a full-history readiness scan", async () => {
    const client = await state.pool.connect();
    try {
      await client.query("BEGIN; SET LOCAL enable_seqscan=off");
      await client.query(`INSERT INTO articles(feed_id,user_id,title,url,created_at)
        SELECT f.id,'alice','Archive','archive:'||n,'2000-01-01' FROM feeds f,generate_series(1,2000) n WHERE f.title='rss'`);
      await client.query("ANALYZE articles");
      const result = await client.query(`EXPLAIN (FORMAT JSON) ${RECAP_CANDIDATES_SQL}`, ["alice",start,end,false,1000]);
      const plan = JSON.stringify(result.rows);
      expect(plan).toContain("articles_owner_recap_ready");
      expect(plan).toMatch(/"Index Cond":"[^"]*created_at/);
      expect(plan).toContain("Index Cond");
    } finally { await client.query("ROLLBACK"); client.release(); }
  });
  it("applies optional source types before the limit and remains owner-bound", async () => {
    await add("custom-source-x", "x", "2026-10-29T23:50Z", "2026-10-29T23:50Z");
    await add("custom-source-other-owner", "x", "2026-10-29T23:59Z", "2026-10-29T23:59Z", null, "Summary", "bob");
    const rows = await fetchRecapCandidates("alice", start, end, false, 1, ["x"]);
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe("custom-source-x");
    expect(rows[0].feed_type).toBe("x");
    await state.pool.query("INSERT INTO feeds(user_id,feed_type,title,url,include_in_recaps) VALUES('alice','rss','bookmarks','bookmarks://imported',true)");
    await add("custom-bookmark", "bookmarks", "2026-10-29T23:51Z", "2026-10-29T23:51Z");
    expect((await fetchRecapCandidates("alice", start, end, false, 100, ["bookmarks"])).map(r => r.title)).toEqual(["custom-bookmark"]);
    expect((await fetchRecapCandidates("alice", start, end, false, 100, ["rss"])).some(r => r.title === "custom-bookmark")).toBe(false);
  });
  it("runs the actual podcast/publication finalization SQL atomically and owner-bound", async () => {
    await state.pool.query("ALTER TABLE articles ADD CONSTRAINT reject_atomic_fixture CHECK(ai_summary IS DISTINCT FROM 'reject-atomic')");
    for (const [type, file, table] of [["podcast", "podcastProcessing.ts", "podcast_transcripts"], ["publication", "publicationProcessing.ts", "publication_issues"]]) {
      const id = await add(`atomic-${type}`,type,"2026-10-20T00:00Z","2026-09-01T00:00Z",null,null);
      if(type === "publication") await state.pool.query("INSERT INTO publication_issues(article_id,user_id,feed_id,status,source_url,storage_path,file_name) SELECT id,user_id,feed_id,'summarizing',url,'fixture','issue.pdf' FROM articles WHERE id=$1",[id]);
      else await state.pool.query("UPDATE podcast_transcripts SET status='summarizing' WHERE article_id=$1",[id]);
      const source = readFileSync(new URL(`../${file}`, import.meta.url),"utf8");
      const sql = source.match(/`(WITH completed AS \(UPDATE [\s\S]*?FROM completed c WHERE a.id=c.article_id AND a.user_id=c.user_id)`/)![1];
      const args = (summary:string,owner="alice") => type === "publication" ? ["{}",43,id,owner,summary,"preview"] : ["{}",id,owner,summary];
      expect((await state.pool.query(sql,args("summary","bob"))).rowCount).toBe(0);
      await expect(state.pool.query(sql,args("reject-atomic"))).rejects.toThrow();
      expect((await state.pool.query(`SELECT status FROM ${table} WHERE article_id=$1`,[id])).rows[0].status).toBe("summarizing");
      expect((await state.pool.query(sql,args("summary"))).rowCount).toBe(1);
      expect((await state.pool.query(`SELECT status FROM ${table} WHERE article_id=$1`,[id])).rows[0].status).toBe("complete");
      const article = (await state.pool.query("SELECT ai_summary,recap_ready_at FROM articles WHERE id=$1",[id])).rows[0];
      expect(article.ai_summary).toBe("summary"); expect(article.recap_ready_at).toBeInstanceOf(Date);
    }
  });
  it("places Grok/X posts by GoodBrief receipt time across half-open cutoff windows, preserving original publication", async () => {
    const original = "2026-10-28T10:00:00Z";
    await add("grok-delayed", "agent_news", "2026-10-30T04:59:59Z", original, null, null);
    await add("grok-at-cutoff", "agent_news", end.toISOString(), original, null, null);
    await add("grok-after-cutoff", "agent_news", "2026-10-30T05:00:00.001Z", original, null, null);
    const morning = await fetchRecapCandidates("alice", start, end, false, 1000, ["agent_news"]);
    const delayed = morning.find(row => row.title === "grok-delayed");
    expect(delayed.published_at.toISOString()).toBe("2026-10-28T10:00:00.000Z");
    expect(delayed.saved_at.toISOString()).toBe("2026-10-30T04:59:59.000Z");
    expect(morning.some(row => row.title === "grok-at-cutoff" || row.title === "grok-after-cutoff")).toBe(false);
    const evening = await fetchRecapCandidates("alice", end, new Date("2026-10-30T16:00Z"), false, 1000, ["agent_news"]);
    expect(evening.map(row => row.title)).toEqual(expect.arrayContaining(["grok-at-cutoff", "grok-after-cutoff"]));
    expect(evening.some(row => row.title === "grok-delayed")).toBe(false);
  });
});
