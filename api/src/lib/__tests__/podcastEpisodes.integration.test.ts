import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedRow } from "../../feeds/types.js";
import type { PodcastFeedDocument } from "../podcastRss.js";
const database = process.env.MCP_TEST_DATABASE_URL;
const state = vi.hoisted(() => ({ pool: null as Pool | null }));
vi.mock("../db.js", () => ({ getPool: () => state.pool }));
import { persistPodcastEpisodes } from "../podcastEpisodes.js";
const feed = { id:"alice-feed",user_id:"alice",title:"Shared page",url:"https://publisher.example/rss",feed_type:"podcast" } as FeedRow;
const document = (count=20): PodcastFeedDocument => ({title:"Shared page",description:"",author:null,
  siteUrl:"https://publisher.example/",imageUrl:null,language:"de",
  episodes:Array.from({length:count},(_,n)=>({guid:`episode-${n}`,title:`Episode ${n}`,description:`Description ${n}`,
    excerpt:`Excerpt ${n}`,pageUrl:"https://publisher.example/all-episodes",audioUrl:`https://media.example/${n}.mp3`,
    audioMimeType:"audio/mpeg",audioFileSize:100+n,durationSeconds:200+n,publishedAt:new Date(Date.UTC(2026,10,10,12-n)).toISOString(),imageUrl:null,author:null})),
});

describe.skipIf(!database)("podcast episode identity in real PostgreSQL", () => {
  beforeAll(async () => {
    const target = new URL(database!);
    if (!["localhost","127.0.0.1"].includes(target.hostname) || target.pathname!=="/mcp_test") throw new Error("Disposable CI database required");
    state.pool = new Pool({connectionString:database,options:"-c search_path=podcast_identity_test,public",max:4});
    await state.pool.query(`CREATE SCHEMA podcast_identity_test;
      CREATE TABLE articles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),feed_id text,user_id text,title text,
        excerpt text,content text,url text,image_url text,published_at timestamptz,content_source text,ai_summary text,
        is_read boolean DEFAULT false,note text,UNIQUE(user_id,url));
      CREATE TABLE podcast_transcripts(article_id uuid PRIMARY KEY REFERENCES articles(id),feed_id text,user_id text,
        episode_guid text,audio_url text,audio_mime_type text,audio_file_size bigint,duration_seconds float,
        language text,metadata jsonb,status text DEFAULT 'pending',transcript_text text,
        words jsonb DEFAULT '[]',turns jsonb DEFAULT '[]',updated_at timestamptz DEFAULT now());`);
  });
  afterAll(async () => { if(state.pool) { await state.pool.query("DROP SCHEMA podcast_identity_test CASCADE"); await state.pool.end(); } });
  beforeEach(async () => { await state.pool!.query("TRUNCATE podcast_transcripts,articles"); });
  const rows = async () => (await state.pool!.query(`SELECT a.*,p.episode_guid,p.audio_url,p.status,p.transcript_text
    FROM articles a JOIN podcast_transcripts p ON p.article_id=a.id ORDER BY a.title`)).rows;

  it("stores every recent episode despite one shared publisher page, without mixing audio", async () => {
    const doc=document();
    expect(await persistPodcastEpisodes(feed,doc,20)).toBe(20);
    expect(await persistPodcastEpisodes(feed,doc,20)).toBe(0);
    const result=await rows(); expect(result).toHaveLength(20);
    for(const e of doc.episodes) expect(result.find(r=>r.episode_guid===e.guid)).toMatchObject({title:e.title,audio_url:e.audioUrl,status:"pending"});
  });
  it("repairs an unprocessed legacy collapse in place and preserves read state and notes", async () => {
    const doc=document(); const first=doc.episodes[0];
    const id=(await state.pool!.query(`INSERT INTO articles(feed_id,user_id,title,url,is_read,note)
      VALUES($1,$2,$3,$4,true,'Keep my note') RETURNING id`,[feed.id,feed.user_id,first.title,first.pageUrl])).rows[0].id;
    await state.pool!.query(`INSERT INTO podcast_transcripts(article_id,feed_id,user_id,episode_guid,audio_url)
      VALUES($1,$2,$3,$4,$5)`,[id,feed.id,feed.user_id,first.guid,doc.episodes[19].audioUrl]);
    expect(await persistPodcastEpisodes(feed,doc,20)).toBe(19);
    expect((await rows()).find(r=>r.id===id)).toMatchObject({title:first.title,audio_url:first.audioUrl,is_read:true,note:"Keep my note"});
    expect(await rows()).toHaveLength(20);
  });
  it.each(["complete","transcribing"])("retains and flags a conflicting %s episode rather than rewriting its evidence", async status => {
    const doc=document(2); await persistPodcastEpisodes(feed,doc,20);
    await state.pool!.query("UPDATE podcast_transcripts SET audio_url=$1,status=$2 WHERE episode_guid=$3",[doc.episodes[1].audioUrl,status,doc.episodes[0].guid]);
    await expect(persistPodcastEpisodes(feed,doc,20)).rejects.toThrow("manual review");
    expect((await rows()).find(r=>r.episode_guid===doc.episodes[0].guid)).toMatchObject({audio_url:doc.episodes[1].audioUrl,status});
  });
  it("never discards a partial transcript while repairing identity", async () => {
    const doc=document(2); await persistPodcastEpisodes(feed,doc,20);
    await state.pool!.query("UPDATE podcast_transcripts SET audio_url=$1,status='failed',transcript_text='Retain evidence' WHERE episode_guid=$2",[doc.episodes[1].audioUrl,doc.episodes[0].guid]);
    await expect(persistPodcastEpisodes(feed,doc,20)).rejects.toThrow("manual review");
    expect((await rows()).find(r=>r.episode_guid===doc.episodes[0].guid).transcript_text).toBe("Retain evidence");
  });
  it("handles concurrent syncs without duplicate or reassigned episodes", async () => {
    const results=await Promise.all([persistPodcastEpisodes(feed,document(),20),persistPodcastEpisodes(feed,document(),20)]);
    expect(results.sort((a,b)=>a-b)).toEqual([0,20]); expect(await rows()).toHaveLength(20);
  });
  it("isolates owners and feeds even for identical GUIDs and URLs", async () => {
    const doc=document(2);
    await persistPodcastEpisodes({...feed,user_id:"bob",id:"bob-feed"},doc,20);
    await persistPodcastEpisodes({...feed,id:"alice-other-feed"},doc,20);
    await persistPodcastEpisodes(feed,doc,20);
    const result=await rows(); expect(result).toHaveLength(6);
    for(const id of ["bob-feed","alice-other-feed",feed.id]) expect(result.filter(r=>r.feed_id===id)).toHaveLength(2);
    expect(await persistPodcastEpisodes(feed,doc,20)).toBe(0);
  });
  it("keeps unique publisher pages, and GUID identity survives changed page/audio URLs", async () => {
    const doc=document(1); doc.episodes[0].pageUrl="https://publisher.example/episode-0";
    await persistPodcastEpisodes(feed,doc,20); const original=(await rows())[0];
    await state.pool!.query("UPDATE articles SET is_read=true,note='Saved note',ai_summary='Saved summary'");
    doc.episodes[0].pageUrl="https://publisher.example/renamed"; doc.episodes[0].audioUrl="https://media.example/new-address.mp3";
    expect(await persistPodcastEpisodes(feed,doc,20)).toBe(0);
    expect((await rows())[0]).toMatchObject({id:original.id,url:original.url,is_read:true,note:"Saved note",ai_summary:"Saved summary",audio_url:doc.episodes[0].audioUrl});
  });
  it("does not collapse distinct GUIDs when the audio URL is also reused", async () => {
    const doc=document(2); doc.episodes[1].audioUrl=doc.episodes[0].audioUrl;
    expect(await persistPodcastEpisodes(feed,doc,20)).toBe(2);
    expect(await persistPodcastEpisodes(feed,doc,20)).toBe(0);
    expect(new Set((await rows()).map(r=>r.episode_guid)).size).toBe(2);
  });
  it("deduplicates repeated GUID entries and keeps the configured history limit", async () => {
    const doc=document(20); doc.episodes.unshift(doc.episodes[0]);
    expect(await persistPodcastEpisodes(feed,doc,3)).toBe(3); expect(await rows()).toHaveLength(3);
  });
  it("does not adopt an unrelated legacy article or its summary merely because the page URL matches", async () => {
    const doc=document(1); doc.episodes[0].pageUrl="https://publisher.example/episode";
    const old=(await state.pool!.query(`INSERT INTO articles(feed_id,user_id,title,url,ai_summary,note)
      VALUES($1,$2,'Other episode',$3,'Retain original summary','Retain original note') RETURNING id`,[feed.id,feed.user_id,doc.episodes[0].pageUrl])).rows[0];
    expect(await persistPodcastEpisodes(feed,doc,20)).toBe(1);
    expect((await state.pool!.query("SELECT title,ai_summary,note FROM articles WHERE id=$1",[old.id])).rows[0])
      .toEqual({title:"Other episode",ai_summary:"Retain original summary",note:"Retain original note"});
    expect((await rows())[0].id).not.toBe(old.id);
  });
  it("rejects unsafe enclosures instead of inventing playable episodes", async () => {
    const doc=document(1); doc.episodes[0].audioUrl="javascript:bad()";
    await expect(persistPodcastEpisodes(feed,doc,20)).rejects.toThrow("valid HTTP(S)");
    expect(await rows()).toHaveLength(0);
  });
});
