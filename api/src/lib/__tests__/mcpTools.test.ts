import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ getPool: vi.fn(), query: vi.fn(), queryOne: vi.fn(), queryRows: vi.fn() }));
vi.mock("../mcpReadDb.js", async () => {const db=await import("../db.js");return {queryOne:db.queryOne,queryRows:db.queryRows};});

import * as registry from "../../feeds/registry.js";
import * as status from "../../feeds/status.js";
import { queryOne, queryRows } from "../db.js";
import { executeMcpTool, listMcpTools, parseGoodBriefUri } from "../mcpTools.js";
import { MCP_UNTRUSTED_DESCRIPTION_SUFFIX } from "../mcpUntrustedContent.js";

const mockedQueryOne = vi.mocked(queryOne);
const mockedQueryRows = vi.mocked(queryRows);

describe("MCP tools", () => {
  beforeEach(() => vi.resetAllMocks());
  it('exposes chart-scoped research and bounded history imports without broadening permissions',()=>{
    const tools=listMcpTools(new Set(['stories:read']),new Set(['stories','ai_actions']));
    const run=tools.find(t=>t.name==='run_story')!;
    expect((run.inputSchema.properties as Record<string, { enum?: string[]; maxItems?: number; description?: string }>).mode.enum).toEqual(['all','report','charts']);
    expect((run.inputSchema.properties as Record<string, { enum?: string[]; maxItems?: number; description?: string }>).dataset_key).toBeTruthy();
    const imports=tools.find(t=>t.name==='import_story_metrics')!;
    expect((imports.inputSchema.properties as Record<string, { enum?: string[]; maxItems?: number; description?: string }>).points.maxItems).toBe(100);
    expect(listMcpTools(new Set(['stories:read'])).map(t=>t.name)).not.toContain('import_story_metrics');
  });
  it('enforces nested import schemas and run modes on the server before database/paid work',async()=>{
    const story_id='00000000-0000-4000-8000-000000000001';
    await expect(executeMcpTool('alice',new Set(),'import_story_metrics',{story_id,points:[{value:15,recorded_at:'2026-09-30',user_id:'bob'}]},new Set(['stories']))).rejects.toThrow('Unsupported field');
    await expect(executeMcpTool('alice',new Set(),'run_story',{story_id,request_id:'test',mode:'unsupported'},new Set(['stories','ai_actions']))).rejects.toThrow('Invalid or unsupported');
    expect(mockedQueryOne).not.toHaveBeenCalled();expect(mockedQueryRows).not.toHaveBeenCalled();
  });

  it("discovers settings and recap tools together and preserves alias grants", () => {
    const read = new Set(["settings:read"]);
    const names = listMcpTools(read, new Set(["settings"])).map(tool => tool.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(expect.arrayContaining([
      "recap_get_weather", "recap_update_watchlist", "list_recap_modules", "recap_list_modules",
      "update_recap_module", "recap_update_module", "get_user_settings", "settings_get",
    ]));
    // The aggregate write and its alias also require the AI actions grant.
    expect(names).not.toContain("settings_update");
    expect(names).not.toContain("update_user_settings");
    const writeOnly = listMcpTools(new Set(), new Set(["settings"])).map(tool => tool.name);
    for (const name of ["recap_get_weather", "recap_list_modules", "settings_get"]) {
      expect(writeOnly).not.toContain(name);
    }
  });

  it("only advertises tools covered by the granted scopes", () => {
    const names = listMcpTools(new Set(["recaps:read"])).map((tool) => tool.name);
    expect(names).toEqual(["get_recap_status", "search", "fetch", "describe_library", "list_library_records", "list_recaps"]);
    expect(listMcpTools(new Set(["articles:read"])).map(tool=>tool.name)).not.toContain("get_recap_status");
  });

  it("keeps write tools hidden until that client receives the matching category", () => {
    const readOnly = listMcpTools(new Set(["articles:read"])).map((tool) => tool.name);
    expect(readOnly).not.toContain("add_feed");
    expect(readOnly).not.toContain("delete_article");

    const sourceWriter = listMcpTools(new Set(["articles:read"]), new Set(["sources"])).map((tool) => tool.name);
    expect(sourceWriter).toContain("add_feed");
    expect(sourceWriter).not.toContain("delete_feed");
    expect(listMcpTools(new Set(), new Set(["sources", "destructive"])).map(t => t.name)).toContain("delete_feed");
    expect(listMcpTools(new Set(), new Set(["destructive"])).map(t => t.name)).not.toContain("delete_feed");
    expect(sourceWriter).not.toContain("delete_article");
    expect(sourceWriter).not.toContain("process_podcast_episode");
  });

  it("delivery is a separate opt-in capability, not implied by Sources or Library", async () => {
    const onlyDelivery = listMcpTools(new Set(), new Set(["delivery"]));
    expect(onlyDelivery.map(t => t.name)).toEqual(["deliver_content", "prepare_agent_news_attachment", "upload_agent_news_attachment", "complete_agent_news_attachment"]);
    await expect(executeMcpTool("alice",new Set(),"import_agent_news_attachment",{file:{download_url:"https://169.254.169.254/"}},new Set(["delivery"]))).rejects.toThrow("Native URL import was retired");
    expect(onlyDelivery[0].inputSchema.properties).not.toHaveProperty("references");
    expect(onlyDelivery[0].inputSchema.additionalProperties).toBe(false);
    expect((onlyDelivery[0].inputSchema.properties as Record<string, { enum?: string[]; maxItems?: number; description?: string }>).content_markdown.description).toContain("descriptive inline links");
    expect(onlyDelivery[0].annotations).toMatchObject({readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false});
    for (const rights of [new Set<string>(),new Set(["sources","library","stories","ai_actions"])]) {
      expect(listMcpTools(new Set(),rights).map(t=>t.name)).not.toContain("deliver_content");
      await expect(executeMcpTool("alice",new Set(),"deliver_content",{},rights)).rejects.toThrow("Missing write permission: delivery");
    }
  });

  it("documents the inline image target across delivery and library attachment tools", () => {
    const tools = listMcpTools(new Set(), new Set(["delivery", "library"]));
    for (const name of ["deliver_content", "prepare_agent_news_attachment", "complete_agent_news_attachment",
      "prepare_article_attachment", "complete_article_attachment"]) {
      const description = tools.find(tool => tool.name === name)?.description;
      expect(description).toContain("![alt](chart.png)");
      expect(description).toContain("goodbrief://article_attachment/{id}");
      expect(description).toContain("Never put temporary upload or signed URLs in report content");
    }
  });

  it("attachment tools require delivery permission and OCR additionally requires AI processing", async () => {
    for (const name of ["prepare_agent_news_attachment", "upload_agent_news_attachment", "complete_agent_news_attachment"]) {
      await expect(executeMcpTool("alice",new Set(),name,{},new Set(["library","ai_actions"])))
        .rejects.toThrow("Missing write permission: delivery");
    }
    await expect(executeMcpTool("alice",new Set(),"complete_agent_news_attachment",{run_ocr:true},new Set(["delivery"])))
      .rejects.toThrow("Missing write permission: ai_actions");
  });

  it("rejects retired reference payloads even from clients with a stale schema", async () => {
    await expect(executeMcpTool("alice", new Set(), "deliver_content", { references: [] }, new Set(["delivery"])))
      .rejects.toThrow("references is not supported");
  });

  it("enforces permissions again when a hidden write tool is called directly", async () => {
    await expect(executeMcpTool(
      "firebase-user-a", new Set(["articles:read"]), "delete_feed",
      { feed_id: "5c0584bd-f8b2-4fc4-b137-460b78c279dc", confirm: true },
    )).rejects.toThrow("Missing write permission: sources");
  });

  it("requires an explicit confirmation even after destructive rights are enabled", async () => {
    await expect(executeMcpTool(
      "firebase-user-a", new Set(["articles:read"]), "delete_feed",
      { feed_id: "5c0584bd-f8b2-4fc4-b137-460b78c279dc", confirm: false },
      new Set(["sources", "destructive"]),
    )).rejects.toThrow("confirm must be true");
  });

  it("cannot bypass the separate deletion grant with a stale tool list or model confirmation", async () => {
    await expect(executeMcpTool("alice", new Set(), "delete_feed", { confirm: true }, new Set(["sources"])))
      .rejects.toThrow("Missing write permission: destructive");
    expect(mockedQueryOne).not.toHaveBeenCalled();
  });

  it("parses only stable GoodBrief resource URIs", () => {
    expect(parseGoodBriefUri("goodbrief://article/5c0584bd-f8b2-4fc4-b137-460b78c279dc")).toEqual({
      kind: "article", id: "5c0584bd-f8b2-4fc4-b137-460b78c279dc",
    });
    expect(parseGoodBriefUri("https://example.com/article/5c0584bd-f8b2-4fc4-b137-460b78c279dc")).toBeNull();
  });

  it("passes the authenticated user id into every recent-article query", async () => {
    mockedQueryRows.mockResolvedValueOnce([]);
    await executeMcpTool("firebase-user-a", new Set(["articles:read"]), "list_recent_articles", { limit: 999 });
    expect(mockedQueryRows).toHaveBeenCalledOnce();
    expect(mockedQueryRows.mock.calls[0][1]).toEqual(["firebase-user-a", 101]);
    expect(mockedQueryRows.mock.calls[0][0]).toContain("a.user_id=$1");
    expect(mockedQueryRows.mock.calls[0][0]).toContain("selected AS MATERIALIZED");
    expect(mockedQueryRows.mock.calls[0][0]).toContain("ORDER BY a.published_at DESC NULLS LAST,a.id DESC");
    expect(mockedQueryOne).not.toHaveBeenCalled();
  });

  it("checks article ownership before listing notes", async () => {
    mockedQueryOne.mockResolvedValueOnce(null);
    await expect(executeMcpTool(
      "firebase-user-a",
      new Set(["articles:read"]),
      "list_article_notes",
      { article_id: "5c0584bd-f8b2-4fc4-b137-460b78c279dc" },
    )).rejects.toThrow("Article not found");
    expect(mockedQueryOne.mock.calls[0][1]).toEqual([
      "5c0584bd-f8b2-4fc4-b137-460b78c279dc",
      "firebase-user-a",
    ]);
    expect(mockedQueryRows).not.toHaveBeenCalled();
  });

  it("returns sync counters and status separately from adapter diagnostics", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const feed = { id, feed_type: "x", feed_subtype: null, url: "x://@sample" };
    const adapter = registry.resolveFeedAdapter(feed)!;
    const resolve = vi.spyOn(registry, "resolveFeedAdapter").mockReturnValue(adapter);
    const sync = vi.spyOn(adapter, "sync");
    const record = vi.spyOn(status, "recordSyncOutcome").mockResolvedValue(undefined);
    try {
      for (const [outcome, expected] of [
        [{status: "success", fetched: 3, inserted: 1, extra: {detail: "adapter detail"}}, {status: "success", fetched: 3, inserted: 1}],
        [{status: "skipped", reason: "adapter detail"}, {status: "skipped"}],
        [{status: "error", message: "adapter detail", httpStatus: 400}, {status: "error", httpStatus: 400, message: expect.any(String)}],
      ] as const) {
        sync.mockResolvedValueOnce(outcome);
        mockedQueryOne.mockResolvedValueOnce(feed).mockResolvedValueOnce(null);
        const result = await executeMcpTool("reader", new Set(), "sync_feed", {feed_id: id}, new Set(["sources"]));
        expect(result).toEqual({feed_id: id, result: expected});
        expect(JSON.stringify(result)).not.toContain("adapter detail");
        expect(record).toHaveBeenLastCalledWith(id, outcome);
      }
    } finally {
      resolve.mockRestore();
      sync.mockRestore();
      record.mockRestore();
    }
  });

  it("normalizes a normal YouTube channel URL before creating a source", async () => {
    mockedQueryOne.mockResolvedValueOnce({
      id: "5c0584bd-f8b2-4fc4-b137-460b78c279dc",
      title: "Channel",
      url: "youtube://@example",
    });
    await executeMcpTool(
      "firebase-user-a",
      new Set(["articles:read"]),
      "add_feed",
      { title: "Channel", url: "https://www.youtube.com/@example", feed_type: "youtube" },
      new Set(["sources"]),
    );
    expect(mockedQueryOne).toHaveBeenCalledOnce();
    expect(mockedQueryOne.mock.calls[0][1]).toContain("firebase-user-a");
    expect(mockedQueryOne.mock.calls[0][1]).toContain("youtube://@example");
  });

  it("uses the same show normalization through MCP", async () => {
    mockedQueryOne.mockResolvedValueOnce({ id: "feed", title: "Show" });
    await executeMcpTool("alice", new Set(["articles:read"]), "add_feed",
      { title: "Show", feed_type: "youtube", url: "https://youtube.com/show/VLPLM4u6XbiXf5rnUvH5NLdV_It2QLgbHBDZ" }, new Set(["sources"]));
    expect(mockedQueryOne.mock.calls[0][1]).toContain("youtube://playlist:PLM4u6XbiXf5rnUvH5NLdV_It2QLgbHBDZ");
  });

  it("cannot fetch another user's article because ownership is part of the lookup", async () => {
    mockedQueryOne.mockResolvedValueOnce(null);
    await expect(executeMcpTool(
      "firebase-user-a",
      new Set(["articles:read"]),
      "fetch",
      { uri: "goodbrief://article/5c0584bd-f8b2-4fc4-b137-460b78c279dc" },
    )).rejects.toThrow("Article not found");
    expect(mockedQueryOne.mock.calls[0][1]).toEqual([
      "5c0584bd-f8b2-4fc4-b137-460b78c279dc",
      "firebase-user-a",
    ]);
    expect(mockedQueryOne.mock.calls[0][0]).toContain("a.user_id=$2");
  });

  it("requires a separate transcript scope before loading transcript text", async () => {
    mockedQueryOne.mockResolvedValueOnce({
      id: "5c0584bd-f8b2-4fc4-b137-460b78c279dc",
      title: "Episode", content: "Summary", url: "https://example.com",
    });
    await expect(executeMcpTool(
      "firebase-user-a",
      new Set(["articles:read"]),
      "fetch",
      {
        uri: "goodbrief://article/5c0584bd-f8b2-4fc4-b137-460b78c279dc",
        include_transcript: true,
      },
    )).rejects.toThrow("Missing OAuth scope: transcripts:read");
    expect(mockedQueryOne).not.toHaveBeenCalled();
  });

  it("appends the shared untrusted-content suffix to content tools and omits it on pure control tools", () => {
    const allScopes = new Set(["articles:read", "recaps:read", "stories:read", "transcripts:read", "settings:read"]);
    const allWrites = new Set(["sources", "library", "stories", "ai_actions", "delivery", "settings", "destructive"]);
    const tools = listMcpTools(allScopes, allWrites);
    for (const name of [
      "search", "fetch", "list_articles", "preview_attachment", "list_library_records",
      "list_feeds", "source_list", "preview_recap_edition", "recap_preview_edition",
      "refresh_article_content", "summarize_article", "fact_check_article", "preview_publication_source",
    ]) {
      const tool = tools.find(item => item.name === name);
      expect(tool?.description, name).toContain(MCP_UNTRUSTED_DESCRIPTION_SUFFIX);
    }
    for (const name of [
      "get_recap_status", "get_user_settings", "connection_get_provider_status",
      "list_tags", "create_tag", "update_article", "list_recap_editions", "delete_recap_edition",
    ]) {
      const tool = tools.find(item => item.name === name);
      expect(tool?.description, name).not.toContain(MCP_UNTRUSTED_DESCRIPTION_SUFFIX);
    }
  });
});
