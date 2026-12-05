import { createHash } from "node:crypto";
import * as healthReads from "../mcpReadDb.js";
import type { Pool } from "pg";
import { adapterLibrary } from '../../adapters/registry.js';
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";

// Runs only against CI's disposable Postgres service. Never uses production DB env.
const databaseUrl = process.env.MCP_TEST_DATABASE_URL;
const state = vi.hoisted(() => ({ pool: null as Pool | null }));
const ocrMocks=vi.hoisted(()=>({input:vi.fn(),llm:vi.fn(),report:vi.fn(),resolved:vi.fn()}));
vi.mock("../attachmentOcrInput.js",async load=>({...await load<typeof import("../attachmentOcrInput.js")>(),openOcrInput:ocrMocks.input}));
vi.mock("../llm.js",async load=>({...await load<typeof import("../llm.js")>(),callLLM:ocrMocks.llm}));
vi.mock("../llmCredentials.js",async load=>({...await load<typeof import("../llmCredentials.js")>(),
  getUserAIPreferences:vi.fn().mockResolvedValue({}),resolveLLMCredential:vi.fn().mockResolvedValue({key:"test-only"})}));
vi.mock("../processingFailures.js",async load=>({...await load<typeof import("../processingFailures.js")>(),reportProcessingFailure:ocrMocks.report,resolveProcessingFailure:ocrMocks.resolved}));
vi.mock("../db.js", () => ({
  getPool: () => state.pool,
  query: (sql: string, args: unknown[]) => state.pool.query(sql, args),
  queryRows: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows,
  queryOne: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows[0] || null,
}));
import { feedsRoutes } from "../../routes/feeds.js";
import { withInternalUserRequest } from "../internalUserRequest.js";
import { executeMcpTool } from "../mcpTools.js";
import { executeReadTool, recapSearchExpression, storySearchExpression } from "../mcpReadTools.js";
import { libraryResources, librarySearchExpression } from "../mcpLibraryResources.js";
import { queueOcr,processOcr,cancelOcr,getOcrStatus } from "../attachmentOcr.js";
import { LLMTransientError } from "../llm.js";

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const owner = uid(9001), otherOwner = uid(9002);
const allScopes = new Set(["articles:read", "recaps:read", "stories:read", "transcripts:read","settings:read"]);
const read = (name: string, args: Record<string, unknown> = {}, scopes = allScopes, user = owner) => executeReadTool(user, scopes, name,
  ["fetch","describe_library","preview_attachment"].includes(name) ? args : {include_total:true,...args});

describe.skipIf(!databaseUrl)("MCP reads with real PostgreSQL (isolated fixtures)", () => {
  useBaselineDatabase(databaseUrl, db => { state.pool = db; });
  beforeAll(async () => {
    await state.pool.query(`INSERT INTO profiles(user_id) VALUES ('${owner}'), ('${otherOwner}')`);
    await state.pool.query(`INSERT INTO feeds(id,user_id,title,url,feed_type,exclude_from_all,include_in_recaps,recap_signal_only,recap_prompt,extraction_config)
      VALUES ($1,'${owner}','Source','https://example.com','rss',true,true,true,'Only funding',
        '{"auto_transcribe":true,"custom_prompt":"Brief it","api_key":"do-not-return","password":"do-not-return"}'),
        ($2,'${otherOwner}','Private','https://private.example','rss',false,true,false,null,'{}');
    `, [uid(1), uid(2)]);
    await state.pool.query(`INSERT INTO articles(id,user_id,feed_id,title,excerpt,url,content,ai_summary,content_source,published_at,created_at)
      SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'${owner}',$1,'Company '||n,CASE WHEN n=100 THEN 'needle' ELSE 'funding startup' END || ' Ordinary excerpt',
        'https://example.com/'||n,repeat('x',60001),'Summary','web','2026-09-20 10:00:00+00'::timestamptz + n*interval '1 microsecond',
        '2026-09-21 10:00:00+00'
      FROM generate_series(100,204) n`, [uid(1)]);
    await state.pool.query(`INSERT INTO articles(id,user_id,feed_id,title,excerpt,url,content,published_at,created_at)
      VALUES ($1,'${otherOwner}',$2,'Private','secret','https://private.example','private funding startup',now(),now())`, [uid(999), uid(2)]);
    await state.pool.query(`INSERT INTO tags(id,user_id,name) VALUES ($1,'${owner}','Exciting startups'),($2,'${owner}','Swiss'),($3,'${otherOwner}','Private')`, [uid(10),uid(11),uid(12)]);
    await state.pool.query(`INSERT INTO article_tags(article_id,tag_id) SELECT id,$1 FROM articles WHERE user_id='${owner}';
    `, [uid(10)]);
    await state.pool.query("INSERT INTO article_tags(article_id,tag_id) VALUES ($1,$2),($1,$3),($4,$5)", [uid(100),uid(11),uid(12),uid(999),uid(10)]);
    await state.pool.query(`INSERT INTO stories(id,user_id,name,summary,metric_config) VALUES ($1,'${owner}','Funding','funding story','{}'),($2,'${otherOwner}','Private','secret','{}')`, [uid(20),uid(21)]);
    await state.pool.query(`INSERT INTO story_articles(story_id,article_id,user_id) SELECT $1,id,user_id FROM articles WHERE user_id='${owner}'`, [uid(20)]);
    await state.pool.query(`INSERT INTO article_comments(id,article_id,user_id,content) VALUES ($1,$2,'${owner}',$3),($4,$2,'${owner}','My note'),($5,$2,'${otherOwner}',$6)`,
      [uid(30),uid(100),'__ai_chat__'+JSON.stringify({role:'assistant',text:'Skalar raised funding. '+ 'a'.repeat(21000)}),uid(31),uid(32),'__ai_chat__'+JSON.stringify({role:'user',text:'private injection'})]);
    await state.pool.query(`INSERT INTO podcast_transcripts(article_id,user_id,feed_id,audio_url,transcript_text,duration_seconds,stt_provider,stt_model,status) VALUES ($1,'${owner}',$2,'https://example.com/audio','transcriptneedle is here',60,'xai','stt','complete')`, [uid(101),uid(1)]);
    await state.pool.query(`INSERT INTO digests(id,user_id,digest_type,content,period_start,period_end) VALUES ($1,'${owner}','morning','Funding recap',now(),now())`, [uid(40)]);
    await state.pool.query(`INSERT INTO story_metric_values(id,story_id,user_id,dataset_key,value,recorded_at) VALUES ($1,$2,'${owner}','main',12,now())`, [uid(50),uid(20)]);
    const insert=async(table:string,row:Record<string,unknown>)=>{
      const keys=Object.keys(row);
      await state.pool.query(`INSERT INTO ${table}(${keys.join(",")}) VALUES (${keys.map((_,i)=>"$"+(i+1)).join(",")})`,Object.values(row));
    };
    for (const [user,base,feed,article,story] of [[owner,1000,1,100,20],[otherOwner,2000,2,999,21]] as const) {
      const common={user_id:user}, id=(n:number)=>uid(base+n);
      await insert("article_attachments",{...common,id:id(15),article_id:uid(article),file_name:"analysis.txt",mime_type:"text/plain",size_bytes:50,storage_path:`${user}/article-attachments/${id(15)}`,indexing_status:"indexed",extracted_text:"attachmentneedle private file text"});
      await insert("story_chat_messages",{...common,id:id(1),story_id:uid(story),role:"assistant",content:"historyneedle discussion"});
      await insert("story_summary_history",{...common,id:id(2),story_id:uid(story),summary:"historyneedle previous summary"});
      await insert("crawler_data_points",{...common,id:id(3),feed_id:uid(feed),data:JSON.stringify({value:42,topic:"historyneedle"}),schema_snapshot:'{"type":"object"}'});
      await insert("publication_issues",{...common,article_id:uid(article),feed_id:uid(feed),source_url:"https://example.com/issue",file_name:"historyneedle issue.pdf",summary_json:'{"tables":[{"value":42}]}',storage_path:"never-export-secret",error:"never-export-secret"});
      await insert("newsletter_raw_emails",{...common,id:id(6),feed_id:uid(feed),article_id:uid(article),subject:"historyneedle newsletter",text_body:"Long "+ "z".repeat(60000),html_body:"<p>original</p>",headers:'{"Authorization":"never-export-secret"}',error:"never-export-secret"});
      await insert("dataset_entries",{...common,id:id(7),dataset_id:uid(story),name:"historyneedle entry",notes:"legacy notes"});
      await insert("dataset_fields",{...common,id:id(8),dataset_id:uid(story),name:"historyneedle field",field_type:"number",options:"{}"});
      await insert("entry_values",{...common,id:id(9),entry_id:id(7),field_id:id(8),value:"42"});
      await insert("entry_articles",{...common,id:id(10),entry_id:id(7),article_id:uid(article)});
      await insert("story_runs",{...common,id:id(17),story_id:uid(story),run_key:"fixture",config_version:1,trigger:"manual",status:"quiet",result:JSON.stringify({report:"historyneedle research"})});
      await insert("story_config_history",{...common,id:id(18),story_id:uid(story),version:1,configuration:JSON.stringify({instructions:"historyneedle monitoring"})});
      await insert("dataset_automations",{...common,id:id(11),story_id:uid(story),name:"historyneedle automation",schedule:"daily",config:'{"api_key":"never-export-secret"}'});
      await insert("story_clusters",{...common,id:id(12),title:"historyneedle cluster",importance:8});
      await insert("prompt_history",{...common,id:id(13),prompt_key:"custom_prompts.article_ai_chat",new_value:"historyneedle prompt"});
      await insert("llm_usage",{...common,provider:"fixture",key_source:"user",feature:"recap",model:"test-model",audio_seconds:75,key_id:"never-export-secret"});
    }
    await state.pool.query("UPDATE podcast_transcripts SET feed_id=$1,words=$2,turns=$3,speaker_map=$4,error='never-export-secret',metadata=$5",[
      uid(1),'[{"word":"hello","start":1,"speaker":0}]','[{"text":"hello","speaker_id":0}]','[{"name":"Speaker 0","confidence":0}]','{"key":"never-export-secret"}']);
    // Deliberately malformed parent links: the child's user_id alone is insufficient.
    await insert("story_chat_messages",{id:uid(3001),user_id:owner,story_id:uid(21),role:"user",content:"foreignparentneedle"});
    await insert("story_summary_history",{id:uid(3002),user_id:owner,story_id:uid(21),summary:"foreignparentneedle"});
    await insert("crawler_data_points",{id:uid(3003),user_id:owner,feed_id:uid(2),data:'{"text":"foreignparentneedle"}'});
    await insert("newsletter_raw_emails",{id:uid(3006),user_id:owner,feed_id:uid(1),article_id:uid(999),subject:"foreignparentneedle"});
    await insert("dataset_entries",{id:uid(3007),user_id:owner,dataset_id:uid(21),name:"foreignparentneedle"});
    await insert("dataset_fields",{id:uid(3008),user_id:owner,dataset_id:uid(21),name:"foreignparentneedle"});
    await insert("entry_values",{id:uid(3009),user_id:owner,entry_id:uid(1007),field_id:uid(2008),value:'"foreignparentneedle"'});
    await insert("entry_articles",{id:uid(3010),user_id:owner,entry_id:uid(1007),article_id:uid(999)});
    await insert("dataset_automations",{id:uid(3011),user_id:owner,story_id:uid(21),name:"foreignparentneedle"});
    await insert("prompt_history",{id:uid(3013),user_id:owner,prompt_key:"api_keys.gemini",new_value:"never-export-secret"});
  });

  it("matches the runtime search expressions to the restored GIN indexes", async () => {
    const searches = libraryResources.filter(r => r.searchable !== false).map(resource => ({
      kind: resource.kind, table: resource.kind === "adapter_record" ? "adapter_records" : resource.from.split(" ")[0],
      expression: librarySearchExpression(resource).replace(/\br\./g, ""),
    }));
    searches.push({ kind: "recap", table: "digests", expression: recapSearchExpression.replace(/\bd\./g, "") },
      { kind: "story", table: "stories", expression: storySearchExpression.replace(/\bs\./g, "") });
    const client = await state.pool.connect();
    try {
      await client.query("BEGIN");
      for (const { kind, table, expression } of searches) {
        await client.query(`CREATE INDEX expected_expression ON ${table} USING gin (to_tsvector('simple'::regconfig,${expression}))`);
        const { rows } = await client.query(`SELECT pg_get_expr(indexprs, indrelid) AS expression FROM pg_index
          WHERE indexrelid IN ('expected_expression'::regclass, $1::regclass)`, [kind === "adapter_record" ? "adapter_record_declared_search" : "idx_mcp_search_" + kind]);
        expect(rows).toHaveLength(2);
        expect(rows[0].expression, kind).toBe(rows[1].expression);
        await client.query("DROP INDEX expected_expression");
      }
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("OCR is opt-in, checkpointed, indexed, page-located and tenant-bound",async()=>{
    const id=uid(4960),article=uid(200);
    await state.pool.query(`INSERT INTO article_attachments(id,article_id,user_id,file_name,mime_type,size_bytes,storage_path,indexing_status)
      VALUES($1,$2,'${owner}','scan.pdf','application/pdf',50,$3,'no_text')`,[id,article,`${owner}/article-attachments/${id}`]);
    const image=vi.fn().mockResolvedValue({mimeType:"image/jpeg",dataBase64:"aGVsbG8=",filename:"page.jpg"});
    const close=vi.fn().mockResolvedValue(undefined);
    ocrMocks.input.mockResolvedValue({count:3,textPages:["","Existing readable layer ".repeat(20),""],image,close});
    ocrMocks.llm.mockReset().mockResolvedValueOnce({text:'{"text":"First page","complete":true}'})
      .mockResolvedValueOnce({text:'{"text":"ocrneedle final page","complete":true}'});
    try {
      await processOcr(owner,id,article);expect(ocrMocks.input).not.toHaveBeenCalled();
      await expect(queueOcr(otherOwner,id,article)).rejects.toThrow("File not found");
      expect(await getOcrStatus(otherOwner,id,article)).toBeNull();
      await queueOcr(owner,id,article);
      expect((await processOcr(owner,id,article))?.ocr_status).toBe("completed");
      expect(ocrMocks.llm).toHaveBeenCalledTimes(2);
      expect(image.mock.calls.map(x=>x[0])).toEqual([1,3]);
      expect(ocrMocks.llm).toHaveBeenCalledWith(expect.objectContaining({userId:owner,credentialPolicy:"user-only",feature:"attachment-ocr",allowOpenRouterFallback:false}));
      const saved=(await state.pool.query("SELECT * FROM article_attachments WHERE id=$1",[id])).rows[0];
      expect(saved.extracted_text.split("\f")).toHaveLength(3);expect(saved.text_layout_version).toBe(1);
      const search=await read("search",{query:"ocrneedle",types:["article"]});
      expect(search.results[0].id).toBe(article);
      const preview=await read("preview_attachment",{attachment_id:id,query:"ocrneedle"});
      expect(preview.match_location.page).toBe(3);expect(preview.ocr_status).toBe("completed");
      const fetched=await read("fetch",{uri:`goodbrief://article_attachment/${id}`});
      expect(fetched.content).toContain('"ocr_status":"completed"');expect(fetched.content).not.toContain('"prompt"');
      await queueOcr(owner,id,article);await processOcr(owner,id,article);
      expect(ocrMocks.llm).toHaveBeenCalledTimes(2);expect(close).toHaveBeenCalled();
    }finally{await state.pool.query("DELETE FROM article_attachments WHERE id=$1",[id]);ocrMocks.input.mockClear();}
  });

  it("OCR transient failure resumes saved pages, with bounded retry and owner notification",async()=>{
    const id=uid(4961),article=uid(200);
    await state.pool.query(`INSERT INTO article_attachments(id,article_id,user_id,file_name,mime_type,size_bytes,storage_path,indexing_status)
      VALUES($1,$2,'${owner}','scan.pdf','application/pdf',50,$3,'no_text')`,[id,article,`${owner}/article-attachments/${id}`]);
    ocrMocks.input.mockResolvedValue({count:2,textPages:["",""],image:vi.fn().mockResolvedValue({mimeType:"image/jpeg",dataBase64:"aA==",filename:"page"}),close:vi.fn().mockResolvedValue(undefined)});
    ocrMocks.llm.mockReset().mockResolvedValueOnce({text:'{"text":"saved page","complete":true}'})
      .mockRejectedValueOnce(new LLMTransientError("gemini","503 high demand"));
    try {
      await queueOcr(owner,id,article);const failed=await processOcr(owner,id,article);
      expect(failed?.ocr_status).toBe("retrying");expect(failed?.ocr_pages_done).toBe(1);
      expect(ocrMocks.report).toHaveBeenCalledWith(expect.objectContaining({userId:owner,articleId:article,outcome:"retrying",automatic:true}));
      await processOcr(owner,id,article);expect(ocrMocks.llm).toHaveBeenCalledTimes(2);
      await state.pool.query("UPDATE article_attachments SET ocr_next_attempt_at=now()-interval '1 second' WHERE id=$1",[id]);
      ocrMocks.llm.mockResolvedValueOnce({text:'{"text":"second page","complete":true}'});
      expect((await processOcr(owner,id,article))?.ocr_status).toBe("completed");
      expect(ocrMocks.llm).toHaveBeenCalledTimes(3);
      expect((await state.pool.query("SELECT extracted_text FROM article_attachments WHERE id=$1",[id])).rows[0].extracted_text).toBe("saved page\fsecond page");
    }finally{await state.pool.query("DELETE FROM article_attachments WHERE id=$1",[id]);}
  });

  it("OCR concurrent workers do not duplicate calls and cancellation rejects late results",async()=>{
    const id=uid(4962),article=uid(200);
    await state.pool.query(`INSERT INTO article_attachments(id,article_id,user_id,file_name,mime_type,size_bytes,storage_path,indexing_status)
      VALUES($1,$2,'${owner}','scan.png','image/png',50,$3,'no_text')`,[id,article,`${owner}/article-attachments/${id}`]);
    ocrMocks.input.mockResolvedValue({count:1,textPages:[""],image:vi.fn().mockResolvedValue({mimeType:"image/png",dataBase64:"aA==",filename:"page"}),close:vi.fn().mockResolvedValue(undefined)});
    let finish!:(value:{ text: string })=>void;
    ocrMocks.llm.mockReset().mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
    let running:ReturnType<typeof processOcr>|undefined;
    try {
      await queueOcr(owner,id,article);running=processOcr(owner,id,article);
      await vi.waitFor(()=>expect(ocrMocks.llm).toHaveBeenCalledTimes(1));
      expect((await processOcr(owner,id,article))?.ocr_status).toBe("running");
      await cancelOcr(owner,id,article);
      finish({text:'{"text":"must not publish","complete":true}'});await running;
      const saved=(await state.pool.query("SELECT * FROM article_attachments WHERE id=$1",[id])).rows[0];
      expect(saved.ocr_status).toBe("cancelled");expect(saved.extracted_text).toBe("");
      expect(ocrMocks.llm).toHaveBeenCalledTimes(1);
    }finally{finish?.({text:'{"text":"","complete":true}'});await running;await state.pool.query("DELETE FROM article_attachments WHERE id=$1",[id]);}
  });

  it("enumerates every tagged article exactly once across microsecond/tied timestamps", async () => {
    let cursor: string | undefined;
    const ids: string[] = [];
    do {
      const page = await read("list_articles", { tag_name: "Exciting startups", limit: 20, ...(cursor ? {cursor} : {}) });
      expect(page.total_count).toBe(105);
      expect(page.applied_filters).toMatchObject({tag_name:"Exciting startups",date_field:"published_at"});
      expect(page.articles.every((a) => a.tags.some((t) => t.name === 'Exciting startups'))).toBe(true);
      ids.push(...page.articles.map((a) => a.id));
      cursor = page.next_cursor;
    } while (cursor);
    expect(new Set(ids).size).toBe(105);
    expect(ids).toHaveLength(105);
    expect(ids[0]).toBe(uid(204));
    expect(ids.at(-1)).toBe(uid(100));
  });
  it("keeps saved-date tie pagination deterministic", async () => {
    const a = await read("list_articles", {date_field:"saved_at",limit:2});
    const b = await read("list_articles", {date_field:"saved_at",limit:2,cursor:a.next_cursor});
    expect(new Set([...a.articles,...b.articles].map((x)=>x.id)).size).toBe(4);
  });
  it("returns actual tags and rejects unknown or foreign tags without widening", async () => {
    await expect(read("list_articles",{tag_name:"does not exist"})).rejects.toThrow("Tag not found");
    await expect(read("list_articles",{tag_id:uid(12)})).rejects.toThrow("Tag not found");
    const page = await read("list_articles",{tag_ids:[uid(10),uid(11)]});
    expect(page.total_count).toBe(1);
    expect(page.articles[0].tags.map((t)=>t.id)).toEqual([uid(10),uid(11)]);
  });
  it("counts owned tag members only, including malformed cross-user links", async () => {
    const page=await read("list_tags");
    expect(page.tags.find((t)=>t.id===uid(10)).article_count).toBe(105);
  });
  it("rejects cursors reused under different filters/accounts/scopes", async () => {
    const page=await read("list_articles",{limit:1});
    await expect(read("list_articles",{limit:1,cursor:page.next_cursor,is_starred:true})).rejects.toThrow("cursor must");
    await expect(read("list_articles",{limit:1,cursor:page.next_cursor},allScopes,otherOwner)).rejects.toThrow("cursor must");
    await expect(read("list_articles",{limit:1,cursor:page.next_cursor},new Set(["articles:read"]))).rejects.toThrow("cursor must");
  });
  it("filters publication dates separately from saved dates and never guesses tagged dates", async () => {
    expect((await read("list_articles",{since:"2026-09-21T00:00:00Z"})).total_count).toBe(0);
    expect((await read("list_articles",{date_field:"saved_at",since:"2026-09-21T00:00:00Z"})).total_count).toBe(105);
    await expect(read("list_articles",{date_field:"tagged_at"})).rejects.toThrow("date_field must");
    await expect(read("list_articles",{since:"yesterday"})).rejects.toThrow("since must");
  });
  it("filters sources/read/starred and returns empty completeness metadata", async () => {
    expect((await read("list_articles",{feed_id:uid(1),source_type:"rss",is_read:false})).total_count).toBe(105);
    const empty=await read("list_articles",{is_starred:true});
    expect(empty).toMatchObject({articles:[],total_count:0,has_more:false,next_cursor:null});
  });
  it("filters search BEFORE limiting and provides matching chat evidence", async () => {
    const page=await read("search",{query:"Skalar",tag_id:uid(11),limit:1});
    expect(page.total_count).toBe(1);
    expect(page.applied_filters).toMatchObject({tag_id:uid(11),types:["article"]});
    expect(page.results[0]).toMatchObject({id:uid(100),tags:[{id:uid(10),name:'Exciting startups'},{id:uid(11),name:'Swiss'}]});
    expect(page.results[0].search_matches[0]).toMatchObject({kind:"chat",message_id:uid(30),role:"assistant"});
    expect(page.results[0].snippet).toContain("Skalar");
  });
  it("paginates mixed search without starving recap/story results", async () => {
    const types=new Set<string>(); let cursor: string|undefined;
    do {
      const page=await read("search",{query:"funding",limit:50,...(cursor?{cursor}:{})});
      page.results.forEach((r)=>types.add(r.type)); cursor=page.next_cursor;
    } while(cursor);
    expect([...types].sort()).toEqual(["article","recap","story"]);
  });
  it("returns the same owner-bound recap read state in list and fetch",async()=>{
    const id=uid(40);
    await state.pool.query("UPDATE digests SET read_at='2026-11-06T12:00Z' WHERE id=$1",[id]);
    try {
      const page=await read("list_recaps",{limit:20});
      expect(page.recaps.find((r)=>r.id===id).read_at).not.toBeNull();
      const fetched=await read("fetch",{uri:`goodbrief://recap/${id}`});
      expect(fetched.read_at).not.toBeNull();
      await expect(read("fetch",{uri:`goodbrief://recap/${id}`},allScopes,otherOwner)).rejects.toThrow("Recap not found");
    } finally {await state.pool.query("UPDATE digests SET read_at=NULL WHERE id=$1",[id]);}
  });
  it("identifies test recaps consistently in MCP list, fetch and search without hiding history",async()=>{
    const id=uid(40);
    await state.pool.query("UPDATE digests SET is_test=true WHERE id=$1",[id]);
    try {
      expect((await read("list_recaps")).recaps.find((r)=>r.id===id).is_test).toBe(true);
      expect((await read("fetch",{uri:`goodbrief://recap/${id}`})).is_test).toBe(true);
      const page=await read("search",{query:"funding",types:["recap"],limit:100});
      expect(page.results.find((r)=>r.id===id)?.is_test).toBe(true);
    } finally {await state.pool.query("UPDATE digests SET is_test=false WHERE id=$1",[id]);}
  });
  it("pages the complete newest-first match set without totals or duplicate article streams",async()=>{
    const expected=await read("search",{query:"funding",sort:"relevance",limit:100});
    const expectedRest=await read("search",{query:"funding",sort:"relevance",limit:100,cursor:expected.next_cursor});
    const found:string[]=[]; let cursor:string|undefined;
    do {
      const page=await read("search",{query:"funding",limit:7,include_total:false,...(cursor?{cursor}:{})});
      expect(page.applied_filters.sort).toBe("newest");
      if(page.has_more) expect(page.total_count).toBeNull();
      found.push(...page.results.map((r)=>r.uri));cursor=page.next_cursor;
    }while(cursor);
    expect(new Set(found).size).toBe(found.length);
    expect([...found].sort()).toEqual([...expected.results,...expectedRest.results].map((r)=>r.uri).sort());
  });
  it("preserves undated and pre-epoch articles and cursor precision",async()=>{
    // Exercise legacy nullable dates in this disposable database.
    await state.pool.query("ALTER TABLE articles ALTER COLUMN published_at DROP NOT NULL");
    await state.pool.query(`INSERT INTO articles(id,user_id,feed_id,url,title,published_at,created_at)
      VALUES ($1,'${owner}',$4,gen_random_uuid()::text,'dateedge',NULL,now()),
        ($2,'${owner}',$4,gen_random_uuid()::text,'dateedge','1960-01-01',now()),
        ($3,'${owner}',$4,gen_random_uuid()::text,'dateedge',NULL,now())`,[uid(4101),uid(4102),uid(4103),uid(1)]);
    try {
      const found:string[]=[];let cursor:string|undefined;
      do {
        const page=await read("search",{query:"dateedge",limit:1,...(cursor?{cursor}:{})});
        found.push(...page.results.map((r)=>r.id));cursor=page.next_cursor;
      }while(cursor);
      expect(found).toEqual([uid(4102),uid(4103),uid(4101)]);
    }finally{await state.pool.query("DELETE FROM articles WHERE id=ANY($1::uuid[])",[[uid(4101),uid(4102),uid(4103)]]);
      await state.pool.query("ALTER TABLE articles ALTER COLUMN published_at SET NOT NULL");
    }
  });
  it("falls back beyond the chronological probe without losing sparse historical matches",async()=>{
    await state.pool.query(`INSERT INTO articles(id,user_id,feed_id,url,title,published_at,created_at)
      SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'${owner}',$1,gen_random_uuid()::text,
        CASE WHEN n=5000 THEN 'oldrareprobe' ELSE 'recentprobe' END,
        '2000-01-01'::timestamptz+(n-5000)*interval '1 day',now()
      FROM generate_series(5000,5300) n`,[uid(1)]);
    try {
      const sparse=await read("search",{query:"oldrareprobe",types:["article"],limit:1,include_total:false});
      expect(sparse.results.map((r)=>r.id)).toEqual([uid(5000)]);
      expect(sparse.has_more).toBe(false);
      const broad=await read("search",{query:"recentprobe",types:["article"],limit:3,include_total:false});
      expect(broad.results.map((r)=>r.id)).toEqual([uid(5300),uid(5299),uid(5298)]);
      expect(broad.has_more).toBe(true);
    }finally{await state.pool.query("DELETE FROM articles WHERE id BETWEEN $1 AND $2",[uid(5000),uid(5300)]);}
  });
  it("keeps stopped-source history searchable and owner-bound", async () => {
    const before = await read("search", { query: "funding", types: ["article"] });
    const sources = await state.pool.query(`SELECT id, extraction_config FROM feeds WHERE user_id='${owner}'`);
    try {
      await state.pool.query("UPDATE feeds SET extraction_config=COALESCE(extraction_config,'{}'::jsonb)||'{\"paused\":true}'::jsonb WHERE user_id=$1",[owner]);
      const after = await read("search", { query: "funding", types: ["article"] });
      expect(after.results.map((r) => r.id)).toEqual(before.results.map((r) => r.id));
      expect(after.total_count).toBe(before.total_count);
      expect(after.results.map((r) => r.id)).not.toContain(uid(999));
    } finally {
      for (const row of sources.rows) await state.pool.query("UPDATE feeds SET extraction_config=$2 WHERE id=$1", [row.id, row.extraction_config]);
    }
  });
  it("respects transcript permission in discovery AND evidence", async () => {
    expect((await read("search",{query:"transcriptneedle"},new Set(["articles:read"]))).total_count).toBe(0);
    const page=await read("search",{query:"transcriptneedle"});
    expect(page.total_count).toBe(1);
    expect(page.results[0].search_matches[0].kind).toBe("transcript");
  });
  it("enforces search scope/filter combinations and newest search", async () => {
    await expect(read("search",{query:"funding",tag_id:uid(10)},new Set(["recaps:read"]))).rejects.toThrow("Missing OAuth scope");
    await expect(read("search",{query:"funding",tag_id:uid(10),types:["recap"]})).rejects.toThrow("types must");
    expect((await read("search",{query:"funding",types:["article"],sort:"newest",limit:1})).results[0].id).toBe(uid(204));
  });
  it("chunks article text without loss and reports a past-end offset honestly", async () => {
    const a=await read("fetch",{uri:`goodbrief://article/${uid(100)}`});
    const b=await read("fetch",{uri:a.uri,content_offset:a.content_next_offset});
    expect(a.content+b.content).toBe("x".repeat(60001));
    expect(b.content_next_offset).toBeNull();
    expect(a.tags).toHaveLength(2);
    const end=await read("fetch",{uri:a.uri,content_offset:999999});
    expect(end.content).toBe(""); expect(end.content_next_offset).toBeNull();
  });
  it("checks article ownership and transcript scope", async () => {
    await expect(read("fetch",{uri:`goodbrief://article/${uid(999)}`})).rejects.toThrow("Article not found");
    await expect(read("fetch",{uri:`goodbrief://article/${uid(101)}`,include_transcript:true},new Set(["articles:read"]))).rejects.toThrow("Missing OAuth scope");
    expect((await read("fetch",{uri:`goodbrief://article/${uid(101)}`,include_transcript:true})).transcript).toContain("transcriptneedle");
  });
  it("reads exact chat messages with chunking, excluding foreign and ordinary notes", async () => {
    const a=await read("list_article_chat",{article_id:uid(100),message_id:uid(30)});
    expect(a.total_count).toBe(1); expect(a.messages[0].role).toBe("assistant");
    const b=await read("list_article_chat",{article_id:uid(100),message_id:uid(30),text_offset:a.messages[0].text_next_offset});
    expect(a.messages[0].text+b.messages[0].text).toBe('Skalar raised funding. '+ 'a'.repeat(21000));
    expect((await read("list_article_notes",{article_id:uid(100)})).notes[0].content).toBe("My note");
    await expect(read("list_article_chat",{article_id:uid(999)})).rejects.toThrow("Article not found");
  });
  it("exposes only safe feed configuration and useful sync state", async () => {
    const page=await read("list_feeds");
    expect(page.feeds).toHaveLength(1);
    expect(page.feeds[0]).toMatchObject({show_in_all_articles:false,include_in_scheduled_recaps:true,high_signal_only:true,recap_focus:"Only funding",processing_settings:{auto_transcribe:true,custom_prompt:"Brief it"}});
    expect(JSON.stringify(page)).not.toContain("do-not-return");
  });
  it("keeps an imported fallback title projected after a URL-only edit", async () => {
    const user = uid(44);
    await state.pool.query("INSERT INTO profiles(user_id) VALUES ($1)", [user]);
    onTestFinished(async () => { await state.pool.query("DELETE FROM feeds WHERE user_id=$1", [user]); });
    const original = "https://example.com/sample/subscription?format=full";
    const replacement = "https://example.org/revised/feed";
    const rights = new Set(["sources"]);
    const config = { paused: true, internal: "internal setting", x_polling: {frequency: "daily", hours: [8], internal: "internal setting"} };
    const weekly = await executeMcpTool(user, allScopes, "add_feed", {
      title: "Weekly", url: "https://example.com/weekly", extraction_config: config,
    }, rights) as {feed: {id: string}};
    const edited = await executeMcpTool(user, allScopes, "update_feed", {feed_id: weekly.feed.id, category: "Review"}, rights);
    const settings = { paused: true, x_polling: {frequency: "daily", hours: [8]} };
    for (const result of [weekly, edited]) {
      expect(result).toMatchObject({feed: {title: "Weekly", url: "https://example.com", extraction_config: settings}});
      expect(JSON.stringify(result)).not.toContain("internal setting");
    }

    // The OPML reader sends xmlUrl as the title when the outline has no label.
    const request = new Request("https://example.com/import", {
      method: "POST", headers: {"Content-Type":"application/json"},
      body: JSON.stringify({feeds: [{title: original, url: original}]}),
    });
    const imported = await withInternalUserRequest(user, request, async () => feedsRoutes.fetch(request));
    expect(await imported.json()).toEqual({inserted: 1});
    const {rows: [source]} = await state.pool.query("SELECT id,extraction_config FROM feeds WHERE user_id=$1 AND url=$2", [user,original]);
    const id = source.id;
    const updated = await executeMcpTool(user, allScopes, "update_feed", {feed_id: id, url: replacement}, rights);
    const expected = { id, title: "Source", url: "https://example.org" };
    expect(updated).toMatchObject({feed: expected});
    const listing = await executeReadTool(user, allScopes, "list_feeds", {});
    expect(listing.feeds).toContainEqual(expect.objectContaining(expected));
    expect(JSON.stringify(listing)).not.toContain("internal setting");
    const first = await executeReadTool(user, allScopes, "list_feeds", {limit: 1});
    expect(first.feeds[0].id).toBe(id);
    expect(JSON.parse(Buffer.from(first.next_cursor, "base64url").toString()).p).toEqual(["Source", first.feeds[0].id]);
    const second = await executeReadTool(user, allScopes, "list_feeds", {limit: 1, cursor: first.next_cursor});
    expect(second.feeds.map(feed => feed.title)).toEqual(["Weekly"]);
    await state.pool.query("INSERT INTO articles(user_id,feed_id,title,url) VALUES ($1,$2,'Edition','https://example.com/item')", [user,id]);
    expect((await executeReadTool(user, allScopes, "list_articles", {feed_id: id})).articles[0]).toMatchObject({title: "Edition", source: "Source"});
    await state.pool.query("INSERT INTO source_health_events(user_id,target_id,kind,event,actor) VALUES ($1,$2,'feed','keep','user')", [user, id]);
    onTestFinished(async () => { await state.pool.query("DELETE FROM source_health_events WHERE target_id=$1", [id]); });
    const health = await executeReadTool(user, allScopes, "get_source_health", {});
    expect(health.events).toContainEqual(expect.objectContaining({target_id: id, title: expected.title}));
    expect(health.actions).toContainEqual(expect.objectContaining({feed_id: id, source_title: expected.title}));
    expect(health.feeds).toContainEqual(expect.objectContaining(expected));
    expect(JSON.stringify(health)).not.toContain(original);
    const saved = await state.pool.query("SELECT title,url,extraction_config FROM feeds WHERE id=$1", [id]);
    expect(saved.rows[0]).toMatchObject({title: original, url: replacement, extraction_config: source.extraction_config});
  });

  it("requires a fresh feed listing after the ordering revision", async () => {
    const args = {include_total: true, limit: 1};
    const fingerprint = createHash("sha256").update(JSON.stringify(
      [owner, [...allScopes].sort(), "list_feeds", Object.entries(args)],
    )).digest("hex");
    const cursor = Buffer.from(JSON.stringify({v: 1, f: fingerprint, p: ["Source", uid(1)]})).toString("base64url");
    await expect(read("list_feeds", {...args, cursor})).rejects.toThrow("valid continuation");
    expect((await read("list_feeds", args)).feeds[0].id).toBe(uid(1));
  });

  it("reads only scalar health settings from legacy source configurations", async () => {
    const keys = ["frequency","expected_interval_days","hydrate_content","hydration_policy_reason"];
    const id = uid(45);
    const config = {frequency: ["daily"], x_polling: {frequency: {value: "daily"}}, expected_interval_days: [7],
      hydrate_content: {mode: "auto"}, hydration_policy_reason: ["sample"]};
    await state.pool.query("INSERT INTO feeds(id,user_id,title,url,extraction_config) VALUES ($1,$2,'Review','https://example.com/review',$3)", [id,owner,config]);
    onTestFinished(async () => { await state.pool.query("DELETE FROM feeds WHERE id=$1", [id]); });
    const row = async () => (await executeReadTool(owner, allScopes, "get_source_health", {})).feeds.find(f => f.id === id);
    expect(await row()).toMatchObject(Object.fromEntries([...keys,"x_polling_frequency"].map(k => [k,null])));
    await state.pool.query("UPDATE feeds SET extraction_config=$2 WHERE id=$1", [id,{
      frequency:"daily", x_polling:{frequency:"hourly"}, expected_interval_days:7, hydrate_content:true, hydration_policy_reason:"summary",
    }]);
    expect(await row()).toMatchObject({frequency:"daily", x_polling_frequency:"hourly", expected_interval_days:"7", hydrate_content:"true", hydration_policy_reason:"summary"});
  });

  it("uses a neutral source label when history is newer than the feed list", async () => {
    const id = uid(20); // Feed and story IDs are independent across tables.
    const title = "https://example.com/review";
    await state.pool.query("INSERT INTO feeds(id,user_id,title,url) VALUES ($1,$2,$3,$3)", [id,owner,title]);
    await state.pool.query("INSERT INTO source_health_events(user_id,target_id,kind,event,actor) VALUES ($1,$2,'feed','keep','user'),($1,$3,'story','keep','user')", [owner,id,uid(20)]);
    onTestFinished(async () => {
      await state.pool.query("DELETE FROM source_health_events WHERE target_id=$1", [id]);
      await state.pool.query("DELETE FROM feeds WHERE id=$1", [id]);
    });
    // Model the earlier read seeing an empty feed list and the later reads seeing the saved events.
    const earlier = vi.spyOn(healthReads, "queryRows").mockResolvedValueOnce([]);
    onTestFinished(() => earlier.mockRestore());
    const health = await executeReadTool(owner, allScopes, "get_source_health", {});
    expect(health.feeds).toEqual([]);
    expect(health.events).toContainEqual(expect.objectContaining({target_id:id,title:"Source"}));
    expect(health.actions).toContainEqual(expect.objectContaining({target_id:id,title:"Source",source_title:"Source"}));
    expect(health.events).toContainEqual(expect.objectContaining({kind:"story", target_id:id, title:"Funding"}));
    expect(health.actions).toContainEqual(expect.objectContaining({kind:"story", target_id:id, title:"Funding", source_title:"Funding"}));
  });

  it("projects notes and newsletter creation responses and keeps the new receiving address", async () => {
    const user = uid(47);
    await state.pool.query("INSERT INTO profiles(user_id,preferences) VALUES ($1,$2)", [user, {
      newsletter_config: {inbound_email_domain: "inbound.example.com", resend_api_key: "fixture"},
    }]);
    const previousDomain = process.env.INBOUND_EMAIL_DOMAIN;
    process.env.INBOUND_EMAIL_DOMAIN = "example.com";
    onTestFinished(() => {
      if (previousDomain === undefined) delete process.env.INBOUND_EMAIL_DOMAIN;
      else process.env.INBOUND_EMAIL_DOMAIN = previousDomain;
    });
    for (const name of ["create_notes_source", "create_newsletter_source"]) {
      const row = await executeMcpTool(user, allScopes, name, {title: "Sample"}, new Set(["sources"])) as Record<string, unknown>;
      onTestFinished(async () => { await state.pool.query("DELETE FROM feeds WHERE id=$1", [row.id]); });
      expect(row).not.toHaveProperty("user_id");
      expect(row).not.toHaveProperty("recap_config");
      expect(row).toMatchObject({ title: "Sample", url: name === "create_notes_source" ? "notes://local" : null, extraction_config: {} });
      if (name === "create_newsletter_source") {
        const saved = await state.pool.query("SELECT url,newsletter_address FROM feeds WHERE id=$1 AND user_id=$2", [row.id,user]);
        expect(saved.rows).toHaveLength(1);
        const { url, newsletter_address } = saved.rows[0];
        expect(url).toMatch(/^newsletter:\/\/[0-9a-f-]{36}$/);
        expect(newsletter_address).toBe("newsletter-" + url.slice("newsletter://".length) + "@inbound.example.com");
        expect(row.newsletter_address).toBe(newsletter_address);
      }
    }
  });
  it("paginates story links and keeps article access separate from story access", async () => {
    const story=await read("fetch",{uri:`goodbrief://story/${uid(20)}`});
    expect(story.linked_articles).toHaveLength(100);
    const rest=await executeReadTool(owner,allScopes,"list_story_articles",{...story.linked_articles_pagination.arguments,cursor:story.linked_articles_pagination.next_cursor});
    expect(rest.articles).toHaveLength(5);
    const restricted=await read("fetch",{uri:`goodbrief://story/${uid(20)}`},new Set(["stories:read"]));
    expect(restricted.linked_articles).toBeUndefined();
    await expect(read("list_story_articles",{story_id:uid(20)},new Set(["stories:read"]))).rejects.toThrow("Missing OAuth scope");
  });
  it("reads recap/story/metric pages and blocks foreign metric access", async () => {
    expect((await read("list_recaps")).recaps).toHaveLength(1);
    expect((await read("fetch",{uri:`goodbrief://recap/${uid(40)}`})).content).toBe("Funding recap");
    expect((await read("list_stories")).stories).toHaveLength(1);
    expect((await read("list_story_metrics",{story_id:uid(20)})).metrics).toHaveLength(1);
    await expect(read("list_story_metrics",{story_id:uid(21)})).rejects.toThrow("Story not found");
  });
  it("rejects unsupported arguments rather than silently ignoring filters", async () => {
    await expect(read("list_articles",{tag:"Exciting startups"})).rejects.toThrow("arguments must");
    await expect(read("list_articles",{limit:-1})).rejects.toThrow("pagination must");
  });

  for (const resource of libraryResources.filter(r => !adapterLibrary.some(a => a.resource.kind === r.kind))) it(`lists and fetches owned ${resource.kind} with explicit scope and tenant isolation`,async()=>{
    if (resource.kind === "adapter_record") {
      const { createDefinition, saveVersion } = await import("../../adapterEngine/store.js");
      const { default: definition } = await import("../../adapterEngine/examples/classifieds.definition.json", {with:{type:"json"}});
      const feed = uid(4909);
      const id = await createDefinition(owner, definition.name, "newsletter");
      onTestFinished(async () => {
        await state.pool.query("DELETE FROM feeds WHERE id=$1", [feed]);
        await state.pool.query("DELETE FROM adapter_definitions WHERE id=$1", [id]);
      });
      const version = await saveVersion(owner, id, 0, definition);
      await state.pool.query("INSERT INTO feeds(id,user_id,title,url,feed_type) VALUES ($1,$2,'Bulletin','https://example.org','newsletter')", [feed, owner]);
      await state.pool.query(`WITH binding AS (INSERT INTO feed_adapter_bindings(user_id,feed_id,definition_version_id,mode)
        VALUES ($1,$2,$3,'active') RETURNING id)
        INSERT INTO adapter_records(user_id,feed_id,binding_id,identity_key,fields)
        SELECT $1,$2,id,repeat('a',64),'{"title":"Lamp"}'::jsonb FROM binding`, [owner,feed,version.id]);
    }
    const page=await read("list_library_records",{collection:resource.kind,limit:100});
    expect(page.total_count).toBeGreaterThan(0);
    expect(page.records.length).toBe(page.total_count);
    expect(page.has_more).toBe(false);
    for(const record of page.records) {
      const result=await read("fetch",{uri:record.uri});
      expect(result.content_format).toBe("json");
      expect(JSON.stringify(result)).not.toContain("never-export-secret");
      await expect(read("fetch",{uri:record.uri},allScopes,otherOwner)).rejects.toThrow("Resource not found");
    }
    for(const missing of resource.scopes) {
      const restricted=new Set([...allScopes].filter(s=>s!==missing));
      await expect(read("list_library_records",{collection:resource.kind},restricted)).rejects.toThrow("Missing OAuth scope");
      await expect(read("fetch",{uri:page.records[0].uri},restricted)).rejects.toThrow("Missing OAuth scope");
    }
  });
  it("never searches mismatched parent links or secret-bearing excluded fields",async()=>{
    expect((await read("search",{query:"foreignparentneedle"})).results).toEqual([]);
    expect((await read("search",{query:"never-export-secret"})).results).toEqual([]);
  });
  it("finds attachment text with named evidence, exposes complete text through MCP, and queues cascade cleanup",async()=>{
    const page=await read("search",{query:"attachmentneedle"});
    expect(page.results).toHaveLength(1);
    expect(page.results[0]).toMatchObject({id:uid(100),search_matches:[{kind:"attachment",attachment_id:uid(1015),attachment_name:"analysis.txt"}]});
    const article=await read("fetch",{uri:`goodbrief://article/${uid(100)}`});
    expect(article.attachments[0].uri).toBe(`goodbrief://article_attachment/${uid(1015)}`);
    const file=await read("fetch",{uri:article.attachments[0].uri});
    expect(JSON.parse(file.content).extracted_text).toContain("attachmentneedle");
    expect(file.content).not.toContain("storage_path");
    await state.pool.query(`INSERT INTO article_attachments(id,article_id,user_id,file_name,mime_type,size_bytes,storage_path,indexing_status,extracted_text)
      VALUES($1,$2,'${owner}','foreign.txt','text/plain',1,'${owner}/article-attachments/foreign','indexed','foreignattachmentneedle')`,[uid(4900),uid(999)]);
    try{expect((await read("search",{query:"foreignattachmentneedle"})).results).toEqual([]);}
    finally{await state.pool.query("DELETE FROM article_attachments WHERE id=$1",[uid(4900)]);}
    expect((await state.pool.query(`SELECT storage_path FROM article_attachment_cleanup WHERE storage_path='${owner}/article-attachments/foreign'`)).rowCount).toBe(1);
  });
  it("shares exact attachment passages, private links and page locations with MCP",async()=>{
    const result=await executeReadTool(owner,allScopes,"preview_attachment",{attachment_id:uid(1015),query:"attachmentneedle"});
    expect(result.parts.some((p)=>p.match&&p.text==="attachmentneedle")).toBe(true);
    expect(result.location.offset).toBe(0);
    expect(result.location.page).toBeNull();
    expect(result.preview_url).toContain(`file=${uid(1015)}`);
    expect(result.preview_url).toContain("fileRevision=");
    expect(JSON.stringify(result)).not.toContain("storage_path");
    const search=await read("search",{query:"attachmentneedle"});
    expect(search.results[0].search_matches[0].attachment_uri).toBe(`goodbrief://article_attachment/${uid(1015)}`);
    expect(search.results[0].search_matches[0].preview_url).toContain("fileQuery=attachmentneedle");
    await expect(executeReadTool(otherOwner,allScopes,"preview_attachment",{attachment_id:uid(1015)})).rejects.toThrow("File not found");
    await expect(executeReadTool(owner,new Set(["recaps:read"]),"preview_attachment",{attachment_id:uid(1015)})).rejects.toThrow("Missing OAuth scope");
    await state.pool.query(`INSERT INTO article_attachments(id,article_id,user_id,file_name,mime_type,size_bytes,storage_path,indexing_status,extracted_text,text_layout_version)
      VALUES($1,$2,'${owner}','pages.pdf','application/pdf',100,'${owner}/article-attachments/pages','indexed',$3,1)`,[uid(4911),uid(100),"\fPage two\fPage three funding details"]);
    try {
      const pdf=await executeReadTool(owner,allScopes,"preview_attachment",{attachment_id:uid(4911),query:"funding"});
      expect(pdf.location.page).toBe(3);
      expect(pdf.parts.some((p)=>p.match&&p.text==="funding")).toBe(true);
      const stale=await executeReadTool(owner,allScopes,"preview_attachment",{attachment_id:uid(4911),query:"funding",offset:0,revision:"00000000000000000000"});
      expect(stale.location_changed).toBe(true);expect(stale.location.page).toBe(3);
    } finally {await state.pool.query("DELETE FROM article_attachments WHERE id=$1",[uid(4911)]);}
  });
  it("enforces the migrated 100 MiB attachment limit in PostgreSQL",async()=>{
    await state.pool.query(`INSERT INTO article_attachments(id,article_id,user_id,file_name,mime_type,size_bytes,storage_path,indexing_status)
      VALUES($1,$2,'${owner}','large.pdf','application/pdf',104857600,'${owner}/article-attachments/size-test','no_text')`,[uid(4910),uid(100)]);
    try {
      await expect(state.pool.query("UPDATE article_attachments SET size_bytes=104857601 WHERE id=$1",[uid(4910)])).rejects.toMatchObject({code:"23514"});
      expect((await state.pool.query("SELECT size_bytes FROM article_attachments WHERE id=$1",[uid(4910)])).rows[0].size_bytes).toBe(104857600);
    } finally {await state.pool.query("DELETE FROM article_attachments WHERE id=$1",[uid(4910)]);}
  });
  it("includes notes and all retained history types with useful evidence",async()=>{
    const notes=await read("search",{query:"My note",types:["article_note"]});
    expect(notes.results[0]).toMatchObject({type:"article_note",article_id:uid(100)});
    expect(notes.results[0].snippet).toContain("My note");
    const page=await read("search",{query:"historyneedle",sort:"newest",limit:100});
    expect(new Set(page.results.map((r)=>r.type))).toEqual(new Set([
      "story_chat","story_run","story_configuration","story_revision","source_snapshot","publication_issue","newsletter",
      "story_entry","story_field","story_automation","cluster","prompt_revision",
    ]));
    expect(page.results.every((r)=>r.snippet.toLowerCase().includes("historyneedle"))).toBe(true);
    for(const result of page.results) expect((await read("fetch",{uri:result.uri})).content_format).toBe("json");
  });
  it("queues file removal when an article is deleted through any route",async()=>{
    await state.pool.query(`INSERT INTO articles(id,user_id,feed_id,title,url) VALUES($1,'${owner}',$2,'temporary attachment parent','https://example.test/temporary')`,[uid(4901),uid(1)]);
    await state.pool.query(`INSERT INTO article_attachments(id,article_id,user_id,file_name,mime_type,size_bytes,storage_path,indexing_status,extracted_text)
      VALUES($1,$2,'${owner}','cascade.txt','text/plain',1,'${owner}/article-attachments/cascade','indexed','cascadeuniqueneedle')`,[uid(4902),uid(4901)]);
    await state.pool.query("DELETE FROM articles WHERE id=$1",[uid(4901)]);
    expect((await state.pool.query("SELECT id FROM article_attachments WHERE id=$1",[uid(4902)])).rowCount).toBe(0);
    expect((await state.pool.query(`SELECT storage_path FROM article_attachment_cleanup WHERE storage_path='${owner}/article-attachments/cascade'`)).rowCount).toBe(1);
    expect((await read("search",{query:"cascadeuniqueneedle"})).results).toEqual([]);
  });
  it("paginates history search and listing completely and binds cursors to collection",async()=>{
    const a=await read("list_library_records",{collection:"article_note",limit:1});
    expect(a.total_count).toBe(1);
    const found:string[]=[]; let cursor:string|undefined;
    do {
      const page=await read("search",{query:"historyneedle",limit:2,...(cursor?{cursor}:{})});
      found.push(...page.results.map((r)=>r.uri));cursor=page.next_cursor;
    }while(cursor);
    // The fixture seeds one historyneedle record for each of the twelve core history types.
    expect(found).toHaveLength(12);expect(new Set(found).size).toBe(12);
    const first=await read("search",{query:"historyneedle",limit:2});
    await expect(read("list_library_records",{collection:"newsletter",limit:2,cursor:first.next_cursor})).rejects.toThrow("cursor must");
  });
  it("reassembles long structured records exactly without exposing backend metadata",async()=>{
    const uri=`goodbrief://newsletter/${uid(1006)}`;
    const parts:string[]=[];let offset:number|undefined;
    do {
      const page=await read("fetch",{uri,content_limit:10000,...(offset?{content_offset:offset}:{})});
      parts.push(page.content);offset=page.content_next_offset;
    }while(offset!==null);
    const payload=JSON.parse(parts.join(""));
    expect(payload.text_body).toBe("Long "+"z".repeat(60000));
    expect(payload.html_body).toBe("<p>original</p>");
    expect(payload).not.toHaveProperty("headers");expect(payload).not.toHaveProperty("error");
    const transcript=JSON.parse((await read("fetch",{uri:`goodbrief://transcript/${uid(101)}`})).content);
    expect(transcript.words[0]).toMatchObject({word:"hello",start:1,speaker:0});
    expect(transcript.turns).toHaveLength(1);expect(transcript.speaker_map).toHaveLength(1);
    expect(transcript).not.toHaveProperty("metadata");
  });
  it("supports exact parent/date filters, rejects unsupported ones, and never accepts user_id",async()=>{
    const page=await read("list_library_records",{collection:"story_chat",story_id:uid(20)});
    expect(page.total_count).toBe(1);
    expect((await read("list_library_records",{collection:"story_chat",story_id:uid(21)})).total_count).toBe(0);
    expect((await read("list_library_records",{collection:"story_chat",before:"1900-01-01T00:00:00Z"})).total_count).toBe(0);
    await expect(read("list_library_records",{collection:"story_chat",feed_id:uid(1)})).rejects.toThrow("not supported");
    await expect(read("list_library_records",{collection:"story_chat",user_id:otherOwner})).rejects.toThrow("arguments must");
    await expect(read("list_library_records",{collection:"profiles"})).rejects.toThrow("supported");
    await expect(read("fetch",{uri:"goodbrief://profiles/"+uid(1)})).rejects.toThrow("Invalid");
  });
  it("makes prompt history and usage explicitly opt-in without weakening transcript scope",async()=>{
    const noSettings=new Set(["articles:read","stories:read","recaps:read","transcripts:read"]);
    expect((await read("describe_library",{},noSettings)).collections.map((r)=>r.collection)).not.toContain("usage");
    expect((await read("search",{query:"historyneedle"},noSettings)).results.some((r)=>r.type==="prompt_revision")).toBe(false);
    await expect(read("search",{query:"historyneedle",types:["prompt_revision"]},noSettings)).rejects.toThrow("settings:read");
    const onlyStories=await read("describe_library",{},new Set(["stories:read"]));
    expect(onlyStories.collections.map((r)=>r.collection)).not.toContain("entry_article");
    const usage=JSON.parse((await read("fetch",{uri:"goodbrief://usage/1"})).content);
    expect(usage.audio_seconds).toBe(75);expect(usage).not.toHaveProperty("key_id");
  });
  it("returns a lightweight first article page without requiring an exact total",async()=>{
    const page=await executeReadTool(owner,allScopes,"list_articles",{limit:3});
    expect(page.articles).toHaveLength(3);
    expect(page).toMatchObject({total_count:null,total_count_exact:false,has_more:true});
    const next=await executeReadTool(owner,allScopes,"list_articles",{limit:3,cursor:page.next_cursor});
    expect(new Set([...page.articles,...next.articles].map((a)=>a.id)).size).toBe(6);
  });
  it("keeps microseconds and NULL publication dates reachable across native pages",async()=>{
    // Exercise legacy nullable dates in this disposable database.
    await state.pool.query("ALTER TABLE articles ALTER COLUMN published_at DROP NOT NULL");
    await state.pool.query(`INSERT INTO articles(id,user_id,feed_id,url,title,published_at,created_at) VALUES ($1,'${owner}',$2,'https://example.test/undated','Undated',NULL,now())`,[uid(9998),uid(1)]);
    try{
      let cursor:string|undefined;const ids:string[]=[];
      do{
        const page=await executeReadTool(owner,allScopes,"list_articles",{limit:30,...(cursor?{cursor}:{})});
        ids.push(...page.articles.map((a)=>a.id));cursor=page.next_cursor;
      }while(cursor);
      expect(new Set(ids).size).toBe(106);expect(ids.at(-1)).toBe(uid(9998));
    }finally{await state.pool.query("DELETE FROM articles WHERE id=$1",[uid(9998)]);
      await state.pool.query("ALTER TABLE articles ALTER COLUMN published_at SET NOT NULL");
    }
  });
});
