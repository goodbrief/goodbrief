import type { UserPreferences } from "../../lib/userPreferences.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rowCount: 1, rows: [] }));
const queryOne = vi.fn(async (..._args: unknown[]): Promise<Record<string, unknown>> => null);
const queryRows = vi.fn(async (..._args: unknown[]): Promise<Record<string, unknown>[]> => []);
const getUserPrefs = vi.fn(async (..._args: unknown[]): Promise<UserPreferences> => ({
  api_keys: { x_bearer: "user-token" },
}));
const logError = vi.fn(async () => undefined);

vi.mock("../../lib/db.js", () => ({ query, queryOne, queryRows }));
vi.mock("../../lib/gemini.js", () => ({ getUserPrefs }));
vi.mock("../../lib/errorLogger.js", () => ({ logError }));
vi.mock("../../lib/xUsage.js", () => ({
  xFetch: (url: string, token: string) => fetch(url, { headers: { Authorization: `Bearer ${token}` } }),
  withXWork: (_user: string, _key: string, work: (lease: { renew(): Promise<void> }) => Promise<unknown>) => work({ renew: async () => undefined }),
  recordXNewsOutcome: vi.fn(),
  xWorkFence: () => "TRUE",
}));

const { syncXAccount, syncXNews } = await import("../adapters/x.js");

const newsFeed = {
  id: "news-1",
  user_id: "user-1",
  title: "X News",
  url: "x-news://AI",
  feed_type: "x",
  feed_subtype: "news",
  extraction_config: { news_query: "AI", max_results: 10 },
  sync_last_success_at: null,
};

const accountFeed = {
  ...newsFeed,
  id: "account-1",
  title: "Gavin Baker",
  url: "x://@gavinsbaker",
  feed_subtype: null,
  extraction_config: { x_user_id: "123" },
};

beforeEach(() => {
  vi.clearAllMocks();
  getUserPrefs.mockResolvedValue({ api_keys: { x_bearer: "user-token" } });
  queryOne.mockImplementation(async (sql: string, params: unknown[]) =>
    sql.includes("SELECT extraction_config") ? { extraction_config: params[0] === "account-1" ? accountFeed.extraction_config : newsFeed.extraction_config } : null);
  queryRows.mockResolvedValue([]);
});

describe("X credential and spend-cap policy", () => {
  it("stores original and quoted authors, while reposts retain the separate reposter", async () => {
    const fetchMock=vi.fn(async (..._args: Parameters<typeof fetch>)=>new Response(JSON.stringify({
      data:[
        {id:"10",author_id:"123",text:"Own comment",referenced_tweets:[{type:"quoted",id:"20"}]},
        {id:"11",author_id:"123",text:"RT @original: Source",referenced_tweets:[{type:"retweeted",id:"21"}]},
        {id:"12",author_id:"123",text:"Unavailable repost",referenced_tweets:[{type:"retweeted",id:"22"}]},
      ],
      includes:{users:[{id:"123",username:"gavinsbaker"},{id:"other",username:"original"}],tweets:[
        {id:"20",author_id:"other",text:"Quoted source"},
        {id:"21",author_id:"other",text:"Original source"},
      ]},
    }),{status:200}));
    vi.stubGlobal("fetch",fetchMock);
    expect(await syncXAccount(accountFeed,{isCron:true})).toMatchObject({status:"success",inserted:3});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url=new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.searchParams.get("expansions")?.split(",")).not.toContain("author_id");
    expect(url.searchParams.get("expansions")?.split(",")).toContain("referenced_tweets.id.author_id");
    const inserts=query.mock.calls.filter(([sql])=>String(sql).includes("INSERT INTO articles"));
    const contents = inserts.map(([, params]) => params[5]); // content is SQL parameter $6
    expect(contents[0]).toContain("X author:</strong> <a href=\"https://x.com/gavinsbaker\"");
    expect(contents[0]).toContain("Quoted X author:</strong> <a href=\"https://x.com/original\"");
    expect(contents[1]).toContain("Original X author:</strong> <a href=\"https://x.com/original\"");
    expect(contents[1]).toContain("Reposted by:</strong> <a href=\"https://x.com/gavinsbaker\"");
    expect(contents[1]).toContain("Original source");
    expect(contents[2]).toContain("Original X author:</strong> Unknown (not supplied)");
    expect(inserts[1][1][3]).toBe("https://x.com/gavinsbaker/status/11"); // retain sync cursor/dedup identity
  });
  it("uses the feed owner's credential for news search", async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
      new Response(JSON.stringify({ data: [] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(syncXNews(newsFeed, { isCron: true })).resolves.toMatchObject({
      status: "success",
      fetched: 0,
      inserted: 0,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({
      Authorization: "Bearer user-token",
    });
  });

  it("fails closed without the feed owner's credential", async () => {
    getUserPrefs.mockResolvedValue({ api_keys: {} });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await syncXNews(newsFeed, { isCron: true });

    expect(result).toMatchObject({
      status: "error",
      message: "Add your own X Bearer Token in Settings → AI → API Keys. GoodBrief does not provide a shared X key.",
      httpStatus: 400,
    });
    expect(result.status === "error" && result.credentialError).toMatchObject({
      name: "XKeyRequiredError",
      provider: "x",
      credentialContext: {
        userId: "user-1",
        keySource: "custom",
        keyId: "own-x-bearer",
        feature: "x-data",
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses the same user token for optional story-post hydration", async () => {
    queryOne.mockResolvedValue({ extraction_config: { ...newsFeed.extraction_config, news_posts_per_story:5 } });
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
      new Response(
        JSON.stringify({
          data: [{
            id: "story-1",
            name: "Story",
            summary: "Summary",
            cluster_posts_results: [{ post_id: "post-1" }],
          }],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await syncXNews(
      { ...newsFeed, extraction_config: { ...newsFeed.extraction_config, news_posts_per_story: 5 } },
      { isCron: true },
    );

    expect(result.status).toBe("success");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/news/search?");
    expect(String(fetchMock.mock.calls[1][0])).toContain("/tweets?");
    expect(fetchMock.mock.calls[1][1]?.headers).toEqual({ Authorization: "Bearer user-token" });
  });

  it("records a timeline spend-cap response as an actionable error", async () => {
    queryOne.mockImplementation(async (sql: string) => sql.includes("SELECT extraction_config") ? {extraction_config:accountFeed.extraction_config} : {url:"https://x.com/gavinsbaker/status/1"});
    vi.stubGlobal("fetch", vi.fn(async () => new Response("payment required", { status: 402 })));

    await expect(syncXAccount(accountFeed, { isCron: true })).resolves.toEqual({
      status: "error",
      message: "X API spend cap reached. Increase the cap in the X developer portal, then sync again.",
      httpStatus: 402,
    });
  });

  it("skips not-due paid work, but manual sync bypasses the schedule", async () => {
    const feed = {...newsFeed,extraction_config:{...newsFeed.extraction_config,x_polling:{frequency:"manual"}}};
    const network = vi.fn(async () => new Response(JSON.stringify({data:[]})));
    vi.stubGlobal("fetch",network);
    expect(await syncXNews(feed,{isCron:true})).toMatchObject({status:"skipped"});
    expect(network).not.toHaveBeenCalled();
    queryOne.mockResolvedValue({extraction_config:feed.extraction_config});
    expect(await syncXNews(feed,{isCron:false})).toMatchObject({status:"success"});
    expect(network).toHaveBeenCalledOnce();
  });

  it("does not write unchanged News rows or fetch their underlying posts", async () => {
    queryRows.mockResolvedValue([{id:"article",url:"https://x.com/i/news/42",title:"Story",excerpt:"Same",content:"<p>Same</p>"}]);
    vi.stubGlobal("fetch",vi.fn(async () => new Response(JSON.stringify({data:[{id:"42",name:"Story",summary:"Same"}]}))));
    expect(await syncXNews(newsFeed,{isCron:false})).toMatchObject({status:"success",inserted:0,extra:{updated:0,unchanged:1}});
    expect(query.mock.calls.some(([sql]) => /(?:INSERT INTO|UPDATE) articles/.test(sql))).toBe(false);
  });

  it("updates changed News and keeps paid cards and read/tag state", async () => {
    const old = {id:"article",url:"https://x.com/i/news/42",title:"Old",excerpt:"Old",content_source:"web",content:"<p>Old</p><h3>Posts behind this story</h3><p>Paid cards</p>"};
    queryRows.mockResolvedValue([old]);
    queryOne.mockImplementation(async (sql:string) => sql.includes("SELECT extraction_config") ? {extraction_config:newsFeed.extraction_config} : old);
    vi.stubGlobal("fetch",vi.fn(async () => new Response(JSON.stringify({data:[{id:"42",name:"New",summary:"New summary",updated_at:"2026-11-06T08:00Z",cluster_posts_results:[{post_id:"123"}]}]}))));
    expect(await syncXNews(newsFeed,{isCron:false})).toMatchObject({status:"success",inserted:0,extra:{updated:1}});
    const call = query.mock.calls.find(([sql]) => sql.includes("UPDATE articles"))!;
    expect(call[1][2]).toBe("<p>New summary</p><h3>Posts behind this story</h3><p>Paid cards</p>");
    expect(call[0]).not.toMatch(/is_read|is_starred|article_tags/);
    expect(call[1].slice(-2)).toEqual(["article","user-1"]);
  });
});
