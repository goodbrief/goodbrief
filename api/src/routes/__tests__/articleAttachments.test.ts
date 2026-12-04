import type { Context, Next } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { Readable } from "node:stream";

const mocks = vi.hoisted(() => ({
  one: vi.fn(), rows: vi.fn(), query: vi.fn(), release: vi.fn(), connect: vi.fn(),
  file: vi.fn(), save: vi.fn(), download: vi.fn(), remove: vi.fn(), cleanup: vi.fn(),
  getSignedUrl: vi.fn(), getMetadata: vi.fn(), createReadStream: vi.fn(),
}));
vi.mock("../../middleware/auth.js", () => ({requireAuth:async(c:Context,next:Next) => {
  if(!c.req.header("Authorization")) return c.json({error:"Unauthenticated"},401);
  c.set("userId", "alice"); await next();
}}));
vi.mock("../../lib/db.js", () => ({queryOne:mocks.one,queryRows:mocks.rows,getPool:()=>({connect:mocks.connect})}));
vi.mock("../../lib/articleAttachmentStorage.js", () => ({
  articleAttachmentBucket:()=>({file:mocks.file}),cleanupArticleAttachments:mocks.cleanup,
}));
import { articleAttachmentRoutes } from "../articleAttachments.js";
const app = new Hono().route("/api/articles", articleAttachmentRoutes);
const article="00000000-0000-4000-8000-000000000001", id="00000000-0000-4000-8000-000000000002";
const base=`/api/articles/${article}/attachments`;
const headers={Authorization:"Bearer test"};
function upload(name:string,content:string) {
  const form=new FormData(); form.set("file",new File([content],name)); return form;
}

describe("article file API isolation",()=>{
  beforeEach(()=>{
    vi.resetAllMocks();
    mocks.connect.mockResolvedValue({query:mocks.query,release:mocks.release});
    mocks.file.mockReturnValue({save:mocks.save,download:mocks.download,delete:mocks.remove,
      getSignedUrl:mocks.getSignedUrl,getMetadata:mocks.getMetadata,createReadStream:mocks.createReadStream});
    mocks.query.mockImplementation(async(sql:string)=>({rows:sql.includes("count(*)")?[{count:0}]:sql.startsWith("SELECT id,article_id")?[]:[{id}]}));
    mocks.one.mockImplementation(async(sql:string)=>sql.startsWith("SELECT id,article_id")?null:{id:article});
    mocks.rows.mockResolvedValue([]);
    mocks.getSignedUrl.mockResolvedValue(["https://storage.googleapis.com/private-capability"]);
    mocks.getMetadata.mockResolvedValue([{size:"4",generation:"7"}]);
    mocks.download.mockResolvedValue([Buffer.from("text")]);
  });
  it("requires authentication before accessing files",async()=>{
    expect((await app.request(base)).status).toBe(401);
    expect(mocks.one).not.toHaveBeenCalled(); expect(mocks.file).not.toHaveBeenCalled();
  });
  it("blocks foreign list/upload/download/reindex/delete before touching storage",async()=>{
    mocks.one.mockResolvedValue(null);
    for(const [suffix,method] of [["","GET"],["","POST"],["/upload-url","POST"],[`/${id}/complete`,"POST"],[`/${id}/download`,"GET"],[`/${id}/preview`,"GET"],[`/${id}/reindex`,"POST"],[`/${id}/ocr/status`,"GET"],[`/${id}/ocr/start`,"POST"],[`/${id}/ocr/cancel`,"POST"],[`/${id}`,"DELETE"]]) {
      expect((await app.request(base+suffix,{method,headers})).status).toBe(404);
    }
    expect(mocks.file).not.toHaveBeenCalled(); expect(mocks.rows).not.toHaveBeenCalled();
    for(const [sql,args] of mocks.one.mock.calls) {expect(sql).toContain("user_id=");expect(args).toContain("alice");}
  });
  it("rejects fake PDFs and disallowed types before storing bytes",async()=>{
    for(const name of ["fake.pdf","bad.html","macro.docm"]) {
      expect((await app.request(base,{method:"POST",headers,body:upload(name,"not a document")})).status).toBe(400);
    }
    expect(mocks.file).not.toHaveBeenCalled();
  });
  it("enforces the actual multipart body size, even without a content-length header",async()=>{
    expect((await app.request(base,{method:"POST",headers,body:upload("large.txt","x".repeat(11*1024*1024))})).status).toBe(413);
    expect(mocks.file).not.toHaveBeenCalled();
  });
  it("saves privately under a generated owner path and commits indexed text",async()=>{
    const response=await app.request(base,{method:"POST",headers,body:upload("report.txt","Skalar supporting research")});
    expect(response.status).toBe(201);
    expect(mocks.file.mock.calls[0][0]).toMatch(/^alice\/article-attachments\/[0-9a-f-]+$/);
    expect(mocks.save.mock.calls[0][1]).toMatchObject({resumable:false,metadata:{cacheControl:"private, no-store"},preconditionOpts:{ifGenerationMatch:0}});
    expect(mocks.query.mock.calls.find(([sql])=>sql.includes("INSERT INTO article_attachments"))?.[1]).toContain("Skalar supporting research");
    expect(mocks.query).toHaveBeenCalledWith("COMMIT");
  });
  it("enforces the article capacity inside the locked transaction",async()=>{
    mocks.query.mockImplementation(async(sql:string)=>({rows:sql.includes("count(*)")?[{count:20}]:[{id}]}));
    expect((await app.request(base,{method:"POST",headers,body:upload("report.txt","text")})).status).toBe(409);
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.query.mock.calls.some(([sql])=>sql.includes("FOR UPDATE"))).toBe(true);
    expect(mocks.query).toHaveBeenCalledWith("ROLLBACK");
  });
  it("forces private attachment downloads with no sniffing or script execution",async()=>{
    mocks.one.mockResolvedValue({storage_path:`alice/article-attachments/${id}`,mime_type:"text/plain",file_name:"report.txt"});
    mocks.createReadStream.mockReturnValue(Readable.from([Buffer.from("private data")]));
    const response=await app.request(`${base}/${id}/download`,{headers});
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-disposition")).toContain("attachment;");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toContain("sandbox");
    expect(response.headers.get("content-length")).toBeNull();
    expect(mocks.download).not.toHaveBeenCalled();
    expect(await response.text()).toBe("private data");
  });
  it("reports a bounded signing error when the image signer is unavailable", async () => {
    mocks.one.mockResolvedValue({ storage_path: `alice/article-attachments/${id}`, mime_type: "image/png", parent_source: "agent_news" });
    mocks.getSignedUrl.mockRejectedValue(new Error("fixture provider detail"));
    const boundary = new Hono().route("/api/articles", articleAttachmentRoutes);
    boundary.onError((err, c) => c.json({ diagnostic: err.message }, 500));
    const response = await boundary.request(`${base}/${id}/inline-image`, { headers });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ diagnostic: "Could not sign the article attachment image" });
  });
  it("returns private escaped text preview data without touching the binary",async()=>{
    mocks.one.mockResolvedValue({id,article_id:article,file_name:"notes.txt",mime_type:"text/plain",extracted_text:"<script>untrusted text</script>",indexing_status:"indexed",text_layout_version:0});
    const response=await app.request(`${base}/${id}/preview`,{headers});
    expect(response.status).toBe(200);expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await response.json()).parts).toEqual([{text:"<script>untrusted text</script>",match:false}]);
    expect(mocks.file).not.toHaveBeenCalled();
  });
  it("rejects malformed preview locations before reading records",async()=>{
    for(const params of ["offset=-1","offset=NaN","offset=1000001","revision=bad"])
      expect((await app.request(`${base}/${id}/preview?${params}`,{headers})).status).toBe(400);
    expect(mocks.one).not.toHaveBeenCalled();
  });
  it("issues a create-only, exactly size-bound upload capability for 100 MiB",async()=>{
    const response=await app.request(`${base}/upload-url`,{method:"POST",headers,body:JSON.stringify({file_name:"research.pdf",size_bytes:104857600})});
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const result=await response.json();
    expect(result.headers).toEqual({"Content-Type":"application/pdf","x-goog-content-length-range":"104857600,104857600","x-goog-if-generation-match":"0"});
    expect(mocks.file).toHaveBeenCalledWith(`alice/article-attachments/pending/${article}/${result.id}`);
    expect(mocks.getSignedUrl).toHaveBeenCalledWith(expect.objectContaining({action:"write",version:"v4",contentType:"application/pdf",extensionHeaders:{"x-goog-content-length-range":"104857600,104857600","x-goog-if-generation-match":"0"}}));
    expect(mocks.rows.mock.calls[0][0]).toContain("interval '1 hour'");
  });
  it("does not sign oversized or unsupported uploads",async()=>{
    for(const body of [{file_name:"huge.pdf",size_bytes:104857601},{file_name:"script.html",size_bytes:50}]) {
      expect((await app.request(`${base}/upload-url`,{method:"POST",headers,body:JSON.stringify(body)})).status).toBe(400);
    }
    expect(mocks.file).not.toHaveBeenCalled();expect(mocks.rows).not.toHaveBeenCalled();
  });
  it("requires an owner/article-bound reservation before reading a pending object",async()=>{
    mocks.one.mockImplementation(async(sql:string)=>sql.includes("FROM articles WHERE")?{id:article}:null);
    expect((await app.request(`${base}/${id}/complete`,{method:"POST",headers,body:JSON.stringify({file_name:"report.txt"})})).status).toBe(404);
    expect(mocks.one).toHaveBeenCalledWith(expect.stringContaining("not_before>now()"),[`alice/article-attachments/pending/${article}/${id}`,"alice"]);
    expect(mocks.file).not.toHaveBeenCalled();
  });
  it("checks stored size before downloading and checks actual magic before publishing",async()=>{
    mocks.getMetadata.mockResolvedValueOnce([{size:"104857601",generation:"7"}]);
    expect((await app.request(`${base}/${id}/complete`,{method:"POST",headers,body:JSON.stringify({file_name:"report.pdf"})})).status).toBe(400);
    expect(mocks.download).not.toHaveBeenCalled();
    expect((await app.request(`${base}/${id}/complete`,{method:"POST",headers,body:JSON.stringify({file_name:"report.pdf"})})).status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("publishes validated immutable bytes at a separate private path and indexes text",async()=>{
    const response=await app.request(`${base}/${id}/complete`,{method:"POST",headers,body:JSON.stringify({file_name:"report.txt",storage_path:"bob/forged"})});
    expect(response.status).toBe(201);
    expect(mocks.file).toHaveBeenCalledWith(`alice/article-attachments/pending/${article}/${id}`,{generation:"7"});
    expect(mocks.download).toHaveBeenCalledWith({start:0,end:104857600});
    expect(mocks.file).toHaveBeenLastCalledWith(`alice/article-attachments/${id}`);
    expect(mocks.save).toHaveBeenCalledWith(Buffer.from("text"),expect.objectContaining({preconditionOpts:{ifGenerationMatch:0},metadata:expect.objectContaining({cacheControl:"private, no-store"})}));
    expect(mocks.query.mock.calls.find(([sql])=>sql.includes("INSERT INTO article_attachments"))?.[1]).toContain("text");
    expect(mocks.query).toHaveBeenCalledWith("DELETE FROM article_attachment_cleanup WHERE storage_path=$1",[`alice/article-attachments/${id}`]);
    expect(mocks.remove).not.toHaveBeenCalled(); // pending remains until capability expiry
    expect(mocks.query).toHaveBeenCalledWith("COMMIT");
  });
  it("is idempotent after a lost completion response without touching storage",async()=>{
    mocks.one.mockResolvedValue({id});
    expect((await app.request(`${base}/${id}/complete`,{method:"POST",headers})).status).toBe(200);
    expect(mocks.file).not.toHaveBeenCalled();
  });
  it("clears a late reservation when another completion wins the parent lock",async()=>{
    mocks.query.mockImplementation(async()=>({rows:[{id}]}));
    expect((await app.request(`${base}/${id}/complete`,{method:"POST",headers,body:JSON.stringify({file_name:"report.txt"})})).status).toBe(200);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledWith("DELETE FROM article_attachment_cleanup WHERE storage_path=$1",[`alice/article-attachments/${id}`]);
    expect(mocks.query).toHaveBeenCalledWith("COMMIT");
  });
  it("keeps the final 20-file check under the article lock for direct uploads",async()=>{
    mocks.query.mockImplementation(async(sql:string)=>({rows:sql.includes("count(*)")?[{count:20}]:sql.startsWith("SELECT id,article_id")?[]:[{id}]}));
    expect((await app.request(`${base}/${id}/complete`,{method:"POST",headers,body:JSON.stringify({file_name:"report.txt"})})).status).toBe(409);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledWith("ROLLBACK");
  });
});
