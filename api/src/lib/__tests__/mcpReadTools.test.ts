import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../db.js", () => ({ queryOne: vi.fn(), queryRows: vi.fn() }));
vi.mock("../mcpReadDb.js", async () => {const db=await import("../db.js");return {queryOne:db.queryOne,queryRows:db.queryRows};});
import { queryOne, queryRows } from "../db.js";
import { chunk, executeReadTool, readPage, readToolDefinitions } from "../mcpReadTools.js";
const one=vi.mocked(queryOne), rows=vi.mocked(queryRows);
const scopes=new Set(["articles:read"]);
const id="00000000-0000-4000-8000-000000000001";
describe("MCP read contract",()=>{
  beforeEach(()=>vi.resetAllMocks());
  it("rejects text queries on collections without a search index",async()=>{
    await expect(executeReadTool("u",new Set(["settings:read"]),"list_library_records",{collection:"usage",query:"x"})).rejects.toThrow("query is not supported");
    expect(one).not.toHaveBeenCalled();expect(rows).not.toHaveBeenCalled();
  });
  it("advertises exact filters and continuation on every collection",()=>{
    for(const tool of readToolDefinitions.filter(t=>!["fetch","describe_library","preview_attachment","get_source_health","get_user_settings","get_x_usage","get_recap_status"].includes(t.name))){
      expect(tool.inputSchema.properties).toHaveProperty("cursor");
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }
    for(const name of ["search","list_articles","list_recent_articles"]){
      expect(readToolDefinitions.find(t=>t.name===name)!.inputSchema.properties).toHaveProperty("tag_id");
    }
    expect(readToolDefinitions.find(t=>t.name==="get_x_usage")!.inputSchema.properties).toMatchObject({days:{enum:[7,30,90]}});
  });
  it("checks scope before accessing a collection",async()=>{
    await expect(executeReadTool("u",new Set(),"list_tags",{})).rejects.toThrow("Missing OAuth scope");
    expect(one).not.toHaveBeenCalled();expect(rows).not.toHaveBeenCalled();
  });
  it('exposes only owned recap runtime status, never private checkpoint/token data',async()=>{
    await expect(executeReadTool('alice',scopes,'get_recap_status',{})).rejects.toThrow('Missing OAuth scope');
    rows.mockResolvedValueOnce([{digest_type:'sample_weekly',status:'stopped',attempt:1,provider_usage_uncertain:true}]);
    const result=await executeReadTool('alice',new Set(['recaps:read']),'get_recap_status',{});
    expect(result).toMatchObject({runs:[{status:'stopped',provider_usage_uncertain:true}]});
    const [sql,args]=rows.mock.calls[0];expect(args).toEqual(['alice']);expect(sql).toContain('WHERE p.user_id=$1');
    expect(sql).not.toContain("value->>'token'");expect(sql).not.toContain("value->'jobRequest'");
  });
  it('gates personal settings and notification history and keeps administrator records excluded',async()=>{
    for(const name of ['get_user_settings','list_user_notifications'])await expect(executeReadTool('alice',scopes,name,{})).rejects.toThrow('Missing OAuth scope');
    one.mockResolvedValueOnce({rows:[]});
    await executeReadTool('alice',new Set(['settings:read']),'list_user_notifications',{});
    expect(one.mock.calls[0][0]).toContain("function_name IS DISTINCT FROM 'admin-action-notification'");
    expect(one.mock.calls[0][1]).toEqual(expect.arrayContaining(['alice',false]));
  });
  it("does not silently ignore misspelled filters",async()=>{
    await expect(executeReadTool("u",scopes,"list_articles",{tag:"x"})).rejects.toThrow("arguments must");
    expect(one).not.toHaveBeenCalled();
  });
  it("never falls back from an unknown tag to unfiltered articles",async()=>{
    one.mockResolvedValueOnce(null);
    await expect(executeReadTool("u",scopes,"list_articles",{tag_name:"x"})).rejects.toThrow("Tag not found");
    expect(one).toHaveBeenCalledTimes(1);
  });
  it("binds tag names as data, including wildcard and SQL punctuation",async()=>{
    one.mockResolvedValueOnce(null);
    await expect(executeReadTool("u",scopes,"list_articles",{tag_name:"%'; DROP TABLE tags;--"})).rejects.toThrow("Tag not found");
    expect(one.mock.calls[0][1]).toEqual(["u","%'; DROP TABLE tags;--"]);
    expect(one.mock.calls[0][0]).not.toContain("DROP");
  });
  it("uses an extra row for continuation and strips internal positions",async()=>{
    one.mockResolvedValueOnce({total_count:3,rows:[{id,_cursor:[1,id]},{id:"two",_cursor:[2,"two"]}]});
    const result=await readPage("u",scopes,"list_tags",{limit:1},"SELECT 1",["u"]);
    expect(result.rows).toEqual([{id}]);expect(result.has_more).toBe(true);
    expect(result.next_cursor).toBeTruthy();expect(result.total_count).toBe(3);
    expect(one.mock.calls[0][0]).toContain("items AS NOT MATERIALIZED");
  });
  it("rejects malformed and oversized cursors before querying",async()=>{
    for(const cursor of ["notjson","x".repeat(4097)]){
      await expect(readPage("u",scopes,"list_tags",{cursor},"SELECT 1",["u"])).rejects.toThrow("cursor must");
    }
    expect(one).not.toHaveBeenCalled();
  });
  it("reports exact chunk positions including empty content",()=>{
    expect(chunk("x".repeat(1500),"text",{text_limit:1000},12000,20000)).toMatchObject({text_next_offset:1000,text_total_chars:1500,text_truncated:true});
    expect(chunk("","content",{})).toMatchObject({content:"",content_next_offset:null,content_total_chars:0,content_truncated:false});
    expect(()=>chunk("abc","content",{content_offset:-1})).toThrow("pagination must");
  });
  it("refuses article-filtered searches under recap-only access",async()=>{
    await expect(executeReadTool("u",new Set(["recaps:read"]),"search",{query:"x",tag_id:id})).rejects.toThrow("Missing OAuth scope: articles:read");
    expect(one).not.toHaveBeenCalled();
  });
  it("does not request transcript candidates without their scope",async()=>{
    rows.mockResolvedValue([]);
    await executeReadTool("u",scopes,"search",{query:"x"});
    expect(rows.mock.calls[0][0]).not.toContain("podcast_transcripts");
    expect(rows.mock.calls[0][0]).toContain("ORDER BY sort_date DESC NULLS LAST,native_id DESC LIMIT 21");
    expect(rows.mock.calls[0][0]).not.toContain("article_tags");
    expect(rows.mock.calls[0][0]).not.toContain("ts_rank");
    expect(rows.mock.calls[0][0]).toContain("recent AS MATERIALIZED");
    expect(rows.mock.calls[0][0]).toContain("full_matches AS MATERIALIZED");
    expect(rows.mock.calls[0][0]).toContain("(SELECT count(*) FROM recent_hits)<21");
  });
  it("keeps explicit relevance sorting and defers article payloads until after paging",async()=>{
    one.mockResolvedValueOnce({total_count:0,rows:[]});
    await executeReadTool("u",scopes,"search",{query:"x",sort:"relevance"});
    expect(one.mock.calls[0][0]).toContain("WHERE false AND pt.user_id=$1");
    expect(one.mock.calls[0][0]).not.toContain("article_tags");
  });
  it("sanitizes newsletter html_body and invisible Unicode on MCP fetch and list_library_records", async () => {
    const rawHtml = '<!-- secret --><style>.h{display:none}</style><div class="h">CSS hidden</div><span style="display:none">Hidden</span><script>alert(1)</script><p>Visible\u200B\u202E\u{E0061}</p>';
    one.mockResolvedValueOnce({
      id,
      title: "Newsletter",
      occurred_at: "2026-08-01T00:00:00Z",
      payload: {
        subject: "Subject\u200B",
        text_body: "Plain\u202E text",
        html_body: rawHtml,
      },
    });
    const fetched = await executeReadTool("u", scopes, "fetch", { uri: `goodbrief://newsletter/${id}` }) as { content: string };
    const payload = JSON.parse(fetched.content);
    expect(payload.html_body).toBe("<p>Visible</p>");
    expect(payload.text_body).toBe("Plain text");
    expect(payload.subject).toBe("Subject");

    one.mockResolvedValueOnce({
      total_count: 1,
      rows: [{
        id,
        title: "Newsletter",
        occurred_at: "2026-08-01T00:00:00Z",
        article_id: null,
        story_id: null,
        feed_id: id,
        entry_id: null,
        payload: { subject: "Subject", text_body: "", html_body: rawHtml },
        _cursor: [1, id],
      }],
    });
    const listed = await executeReadTool("u", scopes, "list_library_records", { collection: "newsletter" }) as { records: Array<{ preview: string; payload?: unknown }> };
    expect(listed.records[0].preview).toContain("<p>Visible</p>");
    expect(listed.records[0].preview).not.toContain("CSS hidden");
    expect(listed.records[0].preview).not.toContain("alert(1)");
    expect(listed.records[0].preview).not.toContain("secret");
    expect(listed.records[0]).not.toHaveProperty("payload");
  });
});
