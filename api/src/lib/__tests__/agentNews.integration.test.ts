import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { pptxFixture } from "./fixtures/pptx.js";
import { getAttachmentPreview } from "../attachmentPreview.js";
const databaseUrl = process.env.MCP_TEST_DATABASE_URL;
const state = vi.hoisted(() => ({ pool: null as Pool | null, blobs: new Map<string,Buffer>(), signed: vi.fn(), ocrSettings: vi.fn() }));
vi.mock("../db.js", () => ({
  getPool: () => state.pool,
  query: (sql: string, args: unknown[]) => state.pool.query(sql,args),
  queryOne: async (sql: string, args: unknown[]) => (await state.pool.query(sql,args)).rows[0] || null,
  queryRows: async (sql: string, args: unknown[]) => (await state.pool.query(sql,args)).rows,
}));
vi.mock("../articleAttachmentStorage.js", () => ({
  articleAttachmentBucket: () => ({file: (path:string) => ({
    getSignedUrl: state.signed,
    getMetadata: async () => {
      if(!state.blobs.has(path))throw Object.assign(new Error("not found"),{code:404});
      return [{size:String(state.blobs.get(path)!.length),generation:"1"}];
    },
    download: async () => [state.blobs.get(path)],
    createReadStream: () => Readable.from([state.blobs.get(path)!]),
    save: async (bytes:Buffer) => {
      if(state.blobs.has(path)) throw Object.assign(new Error("overwrite forbidden"),{code:412});
      state.blobs.set(path,bytes);
    },
  })}),
}));
vi.mock("../attachmentOcr.js", async original => ({
  ...await original<typeof import("../attachmentOcr.js")>(), ocrSettings:state.ocrSettings,
}));
import { deliverAgentNews } from "../agentNews.js";
type FeedResult = { feed: { id: string; url: string | null } };
type UploadResult = { upload_id: string; headers: Record<string, string>; inline_upload?: boolean };
type CompletionResult = { status: string; attachment: { indexing_status: string; ocr_status: string; size_bytes: number; sha256: string; sha256_source: string; preview_url: string } };

import { executeMcpTool } from "../mcpTools.js";
import { storedAttachmentSha256 } from "../articleAttachmentUploads.js";
import { RECAP_CANDIDATE_ORDER } from "../feedRecapPolicy.js";
const a = "00000000-0000-4000-8000-000000000001";
const b = "00000000-0000-4000-8000-000000000002";
const rss = "00000000-0000-4000-8000-000000000003";
const payload = { feed_id: a, delivery_id: "daily", title: "Research", content_markdown: "## Findings\n\nHidden researchneedle in the complete report." };
describe.skipIf(!databaseUrl)("Agent News PostgreSQL delivery", () => {
  useBaselineDatabase(databaseUrl, db => { state.pool = db; });
  beforeAll(async () => {
    vi.stubEnv("APP_ORIGIN", "https://reader.example.com");
    await state.pool.query("INSERT INTO profiles(user_id) VALUES ('alice'), ('bob')");
    state.signed.mockResolvedValue(["https://storage.googleapis.com/test-only-capability"]);
    state.ocrSettings.mockResolvedValue({ready:true,model:"test-ocr",prompt:"Extract text"});
    await state.pool.query(`INSERT INTO feeds (id,user_id,title,url,feed_type,extraction_config) VALUES
      ($1,'alice','Daily','agent-news://daily','agent_news','{}'),
      ($2,'bob','Private','agent-news://private','agent_news','{}'),
      ($3,'alice','RSS','https://example.test','rss','{}')`, [a,b,rss]);
  });
  afterAll(() => { vi.unstubAllEnvs(); });
  it("records delivery usage while new tokens default to read-only", async () => {
    await state.pool.query(`INSERT INTO mcp_oauth_clients(client_id,client_name,redirect_uris) VALUES('fixture','Fixture','[]');
      INSERT INTO mcp_oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,scope,access_expires_at,refresh_expires_at)
      VALUES('alice','fixture','fixture-access','fixture-refresh','articles:read',now(),now())`);
    expect((await state.pool.query("SELECT write_permissions FROM mcp_oauth_tokens")).rows[0].write_permissions).toEqual([]);
    await state.pool.query("INSERT INTO mcp_usage(user_id,tool_name,status,write_permission) VALUES ('alice','fixture','ok','delivery')");
    await expect(state.pool.query("INSERT INTO mcp_usage(user_id,tool_name,status,write_permission) VALUES ('alice','fixture','ok','admin')")).rejects.toMatchObject({code:'23514'});
  });
  it("delivers once under concurrent retries and indexes the full report", async () => {
    const results = await Promise.all(Array.from({length: 5}, () => deliverAgentNews("alice",payload)));
    expect(results.filter(r=>r.status==="created")).toHaveLength(1);
    expect(new Set(results.map(r=>r.article.id)).size).toBe(1);
    const matches = await state.pool.query("SELECT id FROM articles WHERE user_id=$1 AND search_vec @@ plainto_tsquery('english','researchneedle')", ["alice"]);
    expect(matches.rows).toHaveLength(1);
    expect(results[0].article.url).toBe(`https://reader.example.com/?article=${results[0].article.id}`);
  });
  it("does not overwrite a report when an ID is reused with changed content", async () => {
    await expect(deliverAgentNews("alice",{...payload,content_markdown:"Changed"})).rejects.toThrow("delivery_id must be unique");
  });
  it("rejects wrong-owner or non-Agent News destinations", async () => {
    await expect(deliverAgentNews("alice",{...payload,feed_id:b})).rejects.toThrow("Feed not found");
    await expect(deliverAgentNews("bob",payload)).rejects.toThrow("Feed not found");
    await expect(deliverAgentNews("alice",{...payload,feed_id:rss})).rejects.toThrow("Feed not found");
  });
  it("pause rejects new deliveries, preserves receipts, and resume accepts new content", async () => {
    await state.pool.query("UPDATE feeds SET extraction_config='{\"paused\":true}' WHERE id=$1",[a]);
    expect((await deliverAgentNews("alice",payload)).status).toBe("duplicate");
    await expect(deliverAgentNews("alice",{...payload,delivery_id:"new"})).rejects.toThrow("active Agent News");
    await state.pool.query("UPDATE feeds SET extraction_config='{\"paused\":false}' WHERE id=$1",[a]);
    expect((await deliverAgentNews("alice",{...payload,delivery_id:"new"})).status).toBe("created");
  });
  it("channel CRUD uses Sources permission and cannot cross users", async () => {
    const scopes=new Set(["articles:read"]), rights=new Set(["sources"]);
    const created=await executeMcpTool("alice",scopes,"add_feed",{title:"Weekly",feed_type:"agent_news",recap_priority:"high",recap_placement:"research"},rights) as FeedResult;
    expect(created.feed).toMatchObject({recap_priority:"high",recap_placement:"research"});
    expect(created.feed.url).toBeNull();
    const id=created.feed.id;
    const stored=await state.pool.query("SELECT url FROM feeds WHERE id=$1",[id]);
    expect(stored.rows[0].url).toMatch(/^agent-news:\/\//);
    await expect(executeMcpTool("bob",scopes,"update_feed",{feed_id:id,recap_priority:"normal"},rights)).rejects.toThrow("Feed not found");
    await expect(executeMcpTool("alice",scopes,"update_feed",{feed_id:id,recap_priority:"urgent"},rights)).rejects.toThrow();
    const updated=await executeMcpTool("alice",scopes,"update_feed",{feed_id:id,recap_placement:"topics"},rights) as FeedResult;
    expect(updated.feed).toMatchObject({recap_priority:"high",recap_placement:"topics"});
    await executeMcpTool("alice",scopes,"update_feed",{feed_id:id,title:"Weekly report",extraction_config_patch:{paused:true}},rights);
    expect((await state.pool.query("SELECT title,extraction_config FROM feeds WHERE id=$1",[id])).rows[0]).toMatchObject({title:"Weekly report",extraction_config:{paused:true}});
    await expect(executeMcpTool("alice",scopes,"delete_feed",{feed_id:id,confirm:true},rights)).rejects.toThrow("destructive");
    await executeMcpTool("alice",scopes,"delete_feed",{feed_id:id,confirm:true},new Set([...rights,"destructive"]));
    expect((await state.pool.query("SELECT id FROM feeds WHERE id=$1",[id])).rows).toHaveLength(0);
  });
  it("keeps authored citations unchanged in stored reports",async()=>{
    const content="Evidence [1](https://example.com/report).\n\n## References\n\n1. [Acme annual report](https://example.com/report)";
    const receipt=await deliverAgentNews("alice",{...payload,delivery_id:"authored-citations",content_markdown:content});
    expect((await state.pool.query("SELECT content FROM articles WHERE id=$1",[receipt.article.id])).rows[0].content).toBe(content);
  });
  it("SQL priority applies before LIMIT and database rejects invalid settings",async()=>{
    await state.pool.query("UPDATE feeds SET recap_priority='high' WHERE id=$1",[a]);
    await state.pool.query("INSERT INTO articles(user_id,feed_id,title,url,published_at) VALUES('alice',$1,'Fresh normal','fresh-normal',now()),('alice',$2,'Older high','older-high',now()-interval '1 day')",[rss,a]);
    const result=await state.pool.query(`SELECT a.title FROM articles a JOIN feeds f ON f.id=a.feed_id WHERE a.user_id='alice' AND a.url IN ('fresh-normal','older-high') ORDER BY ${RECAP_CANDIDATE_ORDER} LIMIT 1`);
    expect(result.rows[0].title).toBe("Older high");
    await expect(state.pool.query("UPDATE feeds SET recap_priority='invalid' WHERE id=$1",[a])).rejects.toThrow();
    await expect(state.pool.query("UPDATE feeds SET recap_placement='invalid' WHERE id=$1",[a])).rejects.toThrow();
    await state.pool.query("UPDATE feeds SET recap_priority='normal' WHERE id=$1",[a]);
  });
  it("uploads, finalizes concurrently once, indexes text and returns private previews",async()=>{
    const receipt=await deliverAgentNews("alice",{...payload,delivery_id:"attachment-report"});
    const article=receipt.article.id, rights=new Set(["delivery"]);
    const upload=await executeMcpTool("alice",new Set(),"prepare_agent_news_attachment",
      {article_id:article,file_name:"evidence.txt",size_bytes:18},rights) as UploadResult;
    expect(upload.headers["x-goog-if-generation-match"]).toBe("0");
    expect(upload.headers["x-goog-content-length-range"]).toBe("18,18");
    state.blobs.set(`alice/article-attachments/pending/${article}/${upload.upload_id}`,Buffer.from("attachmentneedle!!"));
    const args={article_id:article,upload_id:upload.upload_id,file_name:"evidence.txt"};
    const results=await Promise.all([1,2].map(()=>executeMcpTool("alice",new Set(),"complete_agent_news_attachment",args,rights))) as CompletionResult[];
    expect(results.map(x=>x.status).sort()).toEqual(["created","duplicate"]);
    expect(new URL(results[0].attachment.preview_url).origin).toBe("https://reader.example.com");
    expect(results[0].attachment).not.toHaveProperty("storage_path");
    expect(results[0].attachment).not.toHaveProperty("ocr_state");
    const found=await state.pool.query("SELECT * FROM article_attachments WHERE user_id='alice' AND search_vec @@ plainto_tsquery('english','attachmentneedle')");
    expect(found.rows).toHaveLength(1);
    expect(found.rows[0].ocr_status).toBe("none");
    const saved=state.blobs.get(`alice/article-attachments/${upload.upload_id}`);
    expect(saved?.toString()).toBe("attachmentneedle!!");
    expect((await state.pool.query("SELECT * FROM article_attachment_cleanup WHERE storage_path=$1",[`alice/article-attachments/${upload.upload_id}`])).rows).toHaveLength(0);
    expect((await state.pool.query("SELECT * FROM article_attachment_cleanup WHERE storage_path=$1",[`alice/article-attachments/pending/${article}/${upload.upload_id}`])).rows).toHaveLength(1);
  });
  it("rejects foreign/non-Agent News articles, paused channels and expired uploads",async()=>{
    const own=await deliverAgentNews("alice",{...payload,delivery_id:"attachment-isolation"});
    const foreign=await deliverAgentNews("bob",{...payload,feed_id:b,delivery_id:"attachment-isolation"});
    const prepare=(article:string)=>executeMcpTool("alice",new Set(),"prepare_agent_news_attachment",{article_id:article,file_name:"a.txt",size_bytes:4},new Set(["delivery"]));
    const signedBefore=state.signed.mock.calls.length;
    await expect(prepare(foreign.article.id)).rejects.toThrow("Article not found");
    const rssArticle=(await state.pool.query("INSERT INTO articles(user_id,feed_id,title,content,url) VALUES('alice',$1,'RSS','','https://example.com') RETURNING id",[rss])).rows[0].id;
    await expect(prepare(rssArticle)).rejects.toThrow("Article not found");
    await state.pool.query("UPDATE feeds SET extraction_config='{\"paused\":true}' WHERE id=$1",[a]);
    await expect(prepare(own.article.id)).rejects.toThrow("paused");
    expect(state.signed).toHaveBeenCalledTimes(signedBefore);
    await state.pool.query("UPDATE feeds SET extraction_config='{}' WHERE id=$1",[a]);
    await expect(executeMcpTool("alice",new Set(),"complete_agent_news_attachment",
      {article_id:own.article.id,upload_id:b,file_name:"a.txt"},new Set(["delivery"]))).rejects.toThrow("Upload expired");
  });
  it("rechecks pause at completion and queues requested OCR only with both permissions",async()=>{
    const own=await deliverAgentNews("alice",{...payload,delivery_id:"attachment-ocr"});
    const rights=new Set(["delivery","ai_actions"]);
    const upload=await executeMcpTool("alice",new Set(),"prepare_agent_news_attachment",{article_id:own.article.id,file_name:"chart.png",size_bytes:8},rights) as UploadResult;
    state.blobs.set(`alice/article-attachments/pending/${own.article.id}/${upload.upload_id}`,Buffer.from([137,80,78,71,13,10,26,10]));
    const args={article_id:own.article.id,upload_id:upload.upload_id,file_name:"chart.png",run_ocr:true};
    await state.pool.query("UPDATE feeds SET extraction_config='{\"paused\":true}' WHERE id=$1",[a]);
    await expect(executeMcpTool("alice",new Set(),"complete_agent_news_attachment",args,rights)).rejects.toThrow("paused");
    await state.pool.query("UPDATE feeds SET extraction_config='{}' WHERE id=$1",[a]);
    const result=await executeMcpTool("alice",new Set(),"complete_agent_news_attachment",args,rights) as CompletionResult;
    expect(result.attachment.ocr_status).toBe("queued");
    expect(state.ocrSettings).toHaveBeenCalledWith("alice");
    await state.pool.query("UPDATE feeds SET extraction_config='{\"paused\":true}' WHERE id=$1",[a]);
    expect((await executeMcpTool("alice",new Set(),"complete_agent_news_attachment",args,rights) as { status: string }).status).toBe("duplicate");
    await state.pool.query("UPDATE feeds SET extraction_config='{}' WHERE id=$1",[a]);
  });

  it("transfers small files entirely via MCP with concurrent identical retry and searchable completion",async()=>{
    const own=await deliverAgentNews("alice",{...payload,delivery_id:"inline-attachment"});
    const rights=new Set(["delivery"]), bytes=Buffer.from("inlineattachmentneedle");
    const upload=await executeMcpTool("alice",new Set(),"prepare_agent_news_attachment",{article_id:own.article.id,file_name:"evidence.txt",size_bytes:bytes.length},rights) as UploadResult;
    expect(upload.inline_upload).toEqual({tool:"upload_agent_news_attachment",max_bytes:131072});
    const args={article_id:own.article.id,upload_id:upload.upload_id,file_name:"evidence.txt",content_base64:bytes.toString("base64")};
    const results=await Promise.all([1,2].map(()=>executeMcpTool("alice",new Set(),"upload_agent_news_attachment",args,rights))) as CompletionResult[];
    expect(results.map(r=>r.status).sort()).toEqual(["duplicate","uploaded"]);
    expect(JSON.stringify(results)).not.toContain(args.content_base64);
    expect((await state.pool.query("SELECT id FROM article_attachments WHERE id=$1",[upload.upload_id])).rows).toHaveLength(0);
    await expect(executeMcpTool("alice",new Set(),"upload_agent_news_attachment",{...args,content_base64:Buffer.alloc(bytes.length,65).toString("base64")},rights)).rejects.toThrow("different bytes");
    const done=await executeMcpTool("alice",new Set(),"complete_agent_news_attachment",args,rights) as CompletionResult;
    expect(done.status).toBe("created");
    expect(done.attachment.indexing_status).toBe("indexed");
    expect(done.attachment.ocr_status).toBe("none");
    expect(done.attachment.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(done.attachment.sha256_source).toBe("stored_bytes");
    await expect(storedAttachmentSha256("bob",own.article.id,upload.upload_id)).rejects.toThrow("Attachment not found");
    const found=await state.pool.query("SELECT id FROM article_attachments WHERE user_id='alice' AND search_vec @@ plainto_tsquery('english','inlineattachmentneedle')");
    expect(found.rows).toHaveLength(1);
    expect((await executeMcpTool("alice",new Set(),"complete_agent_news_attachment",args,rights) as { status: string }).status).toBe("duplicate");
    // Re-read the object on retry: do not blindly echo a caller or cached hash.
    state.blobs.set(`alice/article-attachments/${upload.upload_id}`,Buffer.from("short"));
    await expect(executeMcpTool("alice",new Set(),"complete_agent_news_attachment",args,rights)).rejects.toThrow("Stored-file verification failed");
    state.blobs.set(`alice/article-attachments/${upload.upload_id}`,Buffer.alloc(bytes.length,65));
    const rechecked=await executeMcpTool("alice",new Set(),"complete_agent_news_attachment",args,rights) as CompletionResult;
    expect(rechecked.attachment.sha256).not.toBe(done.attachment.sha256);
    state.blobs.set(`alice/article-attachments/${upload.upload_id}`,bytes);
  });

  it("rejects inline uploads without valid owner, channel, reservation, bytes and supported format",async()=>{
    const own=await deliverAgentNews("alice",{...payload,delivery_id:"inline-invalid"});
    const rights=new Set(["delivery"]);
    const upload=await executeMcpTool("alice",new Set(),"prepare_agent_news_attachment",{article_id:own.article.id,file_name:"small.txt",size_bytes:4},rights) as UploadResult;
    const args={article_id:own.article.id,upload_id:upload.upload_id,file_name:"small.txt",content_base64:Buffer.from("test").toString("base64")};
    const send=(changes:Record<string,unknown>={},user="alice")=>executeMcpTool(user,new Set(),"upload_agent_news_attachment",{...args,...changes},rights);
    const before=state.blobs.size;
    await expect(send({},"bob")).rejects.toThrow("Article not found");
    await expect(send({upload_id:b})).rejects.toThrow("expired");
    await expect(send({content_base64:"not base64"})).rejects.toThrow("base64");
    await expect(send({content_base64:Buffer.alloc(131073).toString("base64")})).rejects.toThrow("128 KiB");
    await expect(send({file_name:"fake.pdf"})).rejects.toThrow("extension");
    await state.pool.query("UPDATE feeds SET extraction_config='{\"paused\":true}' WHERE id=$1",[a]);
    await expect(send()).rejects.toThrow("paused");
    await state.pool.query("UPDATE feeds SET extraction_config='{}' WHERE id=$1",[a]);
    await state.pool.query("UPDATE article_attachment_cleanup SET not_before=now()-interval '1 second' WHERE storage_path=$1",[`alice/article-attachments/pending/${own.article.id}/${upload.upload_id}`]);
    await expect(send()).rejects.toThrow("expired");
    expect(state.blobs.size).toBe(before);
  });

  it("publishes a PPTX through the generic tools with searchable speaker notes and slide locations",async()=>{
    const own=await deliverAgentNews("alice",{...payload,delivery_id:"pptx-file"});
    const rights=new Set(["delivery"]),bytes=await pptxFixture().generateAsync({type:"nodebuffer"});
    const upload=await executeMcpTool("alice",new Set(),"prepare_agent_news_attachment",{article_id:own.article.id,file_name:"deck.pptx",size_bytes:bytes.length},rights) as UploadResult;
    const args={article_id:own.article.id,upload_id:upload.upload_id,file_name:"deck.pptx",content_base64:bytes.toString("base64")};
    await executeMcpTool("alice",new Set(),"upload_agent_news_attachment",args,rights);
    const done=await executeMcpTool("alice",new Set(),"complete_agent_news_attachment",args,rights) as CompletionResult;
    expect(done.attachment.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(done.attachment.indexing_status).toBe("indexed");
    expect(done.attachment.ocr_status).toBe("none");
    const found=await state.pool.query("SELECT id FROM article_attachments WHERE user_id='alice' AND search_vec @@ plainto_tsquery('english','pptxnotesneedle')");
    expect(found.rows.map((r)=>r.id)).toContain(upload.upload_id);
    const preview=await getAttachmentPreview("alice",upload.upload_id,{query:"pptxnotesneedle"});
    expect(preview.location.page).toBe(2);expect(preview.location_unit).toBe("slide");
    expect(preview.parts.some(p=>p.match&&p.text==="pptxnotesneedle")).toBe(true);
    await expect(getAttachmentPreview("bob",upload.upload_id)).rejects.toThrow("File not found");
  });

  it("accepts the exact inline size limit and safely recognizes bytes already sent through signed PUT",async()=>{
    const own=await deliverAgentNews("alice",{...payload,delivery_id:"inline-limit"});
    const rights=new Set(["delivery"]), bytes=Buffer.alloc(131072,65);
    const upload=await executeMcpTool("alice",new Set(),"prepare_agent_news_attachment",{article_id:own.article.id,file_name:"limit.txt",size_bytes:bytes.length},rights) as UploadResult;
    const args={article_id:own.article.id,upload_id:upload.upload_id,file_name:"limit.txt",content_base64:bytes.toString("base64")};
    state.blobs.set(`alice/article-attachments/pending/${own.article.id}/${upload.upload_id}`,bytes);
    expect((await executeMcpTool("alice",new Set(),"upload_agent_news_attachment",args,rights) as { status: string }).status).toBe("duplicate");
    const done=await executeMcpTool("alice",new Set(),"complete_agent_news_attachment",args,rights) as CompletionResult;
    expect(done.attachment.size_bytes).toBe(bytes.length);
  });

});
