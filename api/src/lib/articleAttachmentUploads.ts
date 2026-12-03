import type { PoolClient } from "pg";
import { createHash, randomUUID } from "node:crypto";
import { getPool, queryOne, queryRows } from "./db.js";
import { AttachmentInputError, validateAttachment, validateAttachmentMetadata, extractAttachmentText, MAX_ATTACHMENT_BYTES, MAX_ARTICLE_ATTACHMENTS } from "./articleAttachments.js";
import { articleAttachmentBucket } from "./articleAttachmentStorage.js";
import { ocrSettings, OCR_PUBLIC_FIELDS } from "./attachmentOcr.js";
import { supportsOcr } from "./attachmentOcrInput.js";
import { AttachmentWorkError, withAttachmentWork } from "./attachmentWork.js";

export const ATTACHMENT_PUBLIC_FIELDS = `id,article_id,file_name,mime_type,size_bytes,indexing_status,created_at,text_layout_version,${OCR_PUBLIC_FIELDS}`;
// Fits comfortably in the existing 256 KiB MCP JSON body budget after base64.
export const MAX_MCP_ATTACHMENT_BYTES = 128 * 1024;
export const MAX_MCP_ATTACHMENT_BASE64 = 4 * Math.ceil(MAX_MCP_ATTACHMENT_BYTES / 3);
export function decodeMcpAttachment(value: unknown): Buffer {
  if (typeof value !== "string" || !value.length || value.length > MAX_MCP_ATTACHMENT_BASE64)
    throw new AttachmentServiceError("Inline files must be non-empty and at most 128 KiB. Use signed HTTP PUT for larger files.",400);
  // Buffer.from alone silently accepts whitespace, invalid characters and truncation.
  const bytes=Buffer.from(value,"base64");
  if (!bytes.length || bytes.length > MAX_MCP_ATTACHMENT_BYTES || bytes.toString("base64") !== value)
    throw new AttachmentServiceError("Invalid canonical base64 or inline file exceeds 128 KiB.",400);
  return bytes;
}
const fields=ATTACHMENT_PUBLIC_FIELDS;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export class AttachmentServiceError extends Error {
  constructor(message:string, public status:400|404|409) { super(message); }
}
/** Independent read-back of the published object, not the caller's payload or
 * a stored client hash. Stream one immutable generation with size/time bounds. */
export async function storedAttachmentSha256(user:string,article:string,id:string) {
  const file=await queryOne(`SELECT size_bytes FROM article_attachments
    WHERE id=$1 AND article_id=$2 AND user_id=$3
      AND storage_path=$3||'/article-attachments/'||id::text`,[id,article,user]);
  if(!file)throw new AttachmentServiceError("Attachment not found",404);
  const size=Number(file.size_bytes);
  if(!Number.isSafeInteger(size)||size<1||size>MAX_ATTACHMENT_BYTES)throw new AttachmentServiceError("Invalid stored attachment size",400);
  try {
    const path=`${user}/article-attachments/${id}`;
    const [meta]=await articleAttachmentBucket().file(path).getMetadata();
    if(Number(meta.size)!==size||!meta.generation)throw new Error("Stored size mismatch");
    const stream=articleAttachmentBucket().file(path,{generation:meta.generation}).createReadStream({validation:"crc32c"});
    const timer=setTimeout(()=>stream.destroy(new Error("Checksum timeout")),30_000);
    const hash=createHash("sha256");let count=0;
    try {
      for await(const chunk of stream) {
        count+=chunk.length;
        if(count>size)throw new Error("Stored size mismatch");
        hash.update(chunk);
      }
      if(count!==size)throw new Error("Stored size mismatch");
      return hash.digest("hex");
    } finally {clearTimeout(timer);stream.destroy();}
  } catch {
    throw new AttachmentServiceError("Stored-file verification failed. The attachment may already be published; retry completion with the same upload ID.",409);
  }
}
async function requireOwnedArticle(article:string,user:string,agentNewsOnly:boolean) {
  if (!uuid.test(article)) throw new AttachmentServiceError("Invalid article ID",400);
  const found=await queryOne(`SELECT id FROM articles WHERE id=$1 AND user_id=$2
    ${agentNewsOnly ? "AND EXISTS (SELECT 1 FROM feeds f WHERE f.id=articles.feed_id AND f.user_id=$2 AND f.feed_type='agent_news')" : ""}`,[article,user]);
  if (!found) throw new AttachmentServiceError("Article not found",404);
}
async function requireActiveChannel(article:string,user:string,client?:PoolClient) {
  // Lock the feed before the article when publishing, ordering pause/delete
  // against completion. A signed upload URL alone never publishes a file.
  const sql=`SELECT f.id FROM feeds f JOIN articles a ON a.feed_id=f.id AND a.user_id=$2
    WHERE a.id=$1 AND f.user_id=$2 AND f.feed_type='agent_news'
      AND (f.extraction_config->'paused') IS DISTINCT FROM 'true'::jsonb
    ${client ? "FOR SHARE OF f" : ""}`;
  const found=client ? (await client.query(sql,[article,user])).rows[0] : await queryOne(sql,[article,user]);
  if(!found) throw new AttachmentServiceError("Agent News channel is paused or unavailable",409);
}

/** Shared by UI and MCP. Never accept caller-supplied storage paths or URLs. */
export async function createAttachmentUpload(user:string,article:string,body:Record<string,unknown>,agentNewsOnly=false) {
  await requireOwnedArticle(article, user, agentNewsOnly);
  if (agentNewsOnly) await requireActiveChannel(article, user);
  const size = Number(body.size_bytes);
  let info;
  try { info = validateAttachmentMetadata(String(body.file_name || ""), size); }
  catch (e) { if (e instanceof AttachmentInputError) throw new AttachmentServiceError(e.message,400); throw e; }
  const id = randomUUID(), path = `${user}/article-attachments/pending/${article}/${id}`;
  // Keep this cleanup reservation even after completion: a signed URL stays
  // usable until expiry. Cleanup runs only after that expiry plus a safety gap.
  await queryRows("INSERT INTO article_attachment_cleanup(storage_path,user_id,not_before) VALUES($1,$2,now()+interval '1 hour')", [path,user]);
  const headers = {
    "Content-Type": info.mimeType,
    "x-goog-content-length-range": `${size},${size}`,
    "x-goog-if-generation-match": "0",
  };
  const [url] = await articleAttachmentBucket().file(path).getSignedUrl({
    version:"v4", action:"write", expires:Date.now()+15*60*1000, contentType:info.mimeType,
    extensionHeaders:{"x-goog-content-length-range":headers["x-goog-content-length-range"], "x-goog-if-generation-match":"0"},
  });
  return {id,url,headers,expires_in:900};
}

/** MCP-only transfer alternative. Same private staging/validation/publication
 * path as signed PUT; no remote URL fetch, overwrite, OCR or publication here. */
export async function uploadAttachmentBytes(user:string,article:string,id:string,body:Record<string,unknown>,agentNewsOnly=true) {
  return stageAttachmentBytes(user,article,id,String(body.file_name||""),decodeMcpAttachment(body.content_base64),agentNewsOnly);
}

async function requireUploadSlot(user:string,article:string,id:string,agentNewsOnly:boolean) {
  if (!uuid.test(id)) throw new AttachmentServiceError("Invalid upload ID",400);
  await requireOwnedArticle(article,user,agentNewsOnly);
  if(agentNewsOnly)await requireActiveChannel(article,user);
  const path=`${user}/article-attachments/pending/${article}/${id}`;
  const reservation=await queryOne("SELECT storage_path FROM article_attachment_cleanup WHERE storage_path=$1 AND user_id=$2 AND not_before>now()",[path,user]);
  if(!reservation) throw new AttachmentServiceError("Upload expired. Please prepare a new upload.",404);
  return path;
}

async function stageAttachmentBytes(user:string,article:string,id:string,name:string,bytes:Buffer,agentNewsOnly:boolean) {
  let info;
  try {info=validateAttachment(name,bytes);}
  catch(e) {if(e instanceof AttachmentInputError)throw new AttachmentServiceError(e.message,400);throw e;}
  const path=await requireUploadSlot(user,article,id,agentNewsOnly);
  const file=articleAttachmentBucket().file(path);
  try {
    await file.save(bytes,{resumable:false,contentType:info.mimeType,metadata:{cacheControl:"private, no-store"},preconditionOpts:{ifGenerationMatch:0}});
  } catch(e:unknown) {
    if((e as { code?: number | string })?.code!==412) throw e;
    // Safe retry after a lost response, including a preceding signed PUT. Never
    // replace different bytes or read an unbounded object from a larger upload.
    const [meta]=await file.getMetadata();
    if(Number(meta.size)!==bytes.length) throw new AttachmentServiceError("Upload already contains different bytes. Prepare a new upload.",409);
    const [previous]=await articleAttachmentBucket().file(path,{generation:meta.generation}).download({start:0,end:bytes.length});
    if(!previous.equals(bytes)) throw new AttachmentServiceError("Upload already contains different bytes. Prepare a new upload.",409);
    return {upload_id:id,status:"duplicate",size_bytes:bytes.length,next_step:agentNewsOnly?"complete_agent_news_attachment":"complete_article_attachment"};
  }
  return {upload_id:id,status:"uploaded",size_bytes:bytes.length,next_step:agentNewsOnly?"complete_agent_news_attachment":"complete_article_attachment"};
}

export async function completeAttachmentUpload(user:string,article:string,id:string,body:Record<string,unknown>,agentNewsOnly=false) {
  if (!uuid.test(id)) throw new AttachmentServiceError("Invalid upload ID",400);
  await requireOwnedArticle(article,user,agentNewsOnly);
  // A retry after a lost response is idempotent, never a duplicate upload.
  const existing = await queryOne(`SELECT ${fields} FROM article_attachments WHERE id=$1 AND article_id=$2 AND user_id=$3`,[id,article,user]);
  if (existing) return {attachment:existing,created:false};
  if (agentNewsOnly) await requireActiveChannel(article,user);
  if(body.run_ocr!==undefined&&typeof body.run_ocr!=="boolean")throw new AttachmentServiceError("Invalid OCR option",400);
  const pendingPath=`${user}/article-attachments/pending/${article}/${id}`;
  const reservation=await queryOne("SELECT storage_path FROM article_attachment_cleanup WHERE storage_path=$1 AND user_id=$2 AND not_before>now()",[pendingPath,user]);
  if (!reservation) throw new AttachmentServiceError("Upload expired. Please upload the file again.",404);
  const pending=articleAttachmentBucket().file(pendingPath);
  let metadata;
  try { [metadata]=await pending.getMetadata(); }
  catch(e:unknown) {
    if((e as { code?: number | string })?.code===404) throw new AttachmentServiceError("Upload bytes not found. PUT the file to the upload URL before completing.",404);
    throw e;
  }
  const size=Number(metadata.size);
  let info;
  try { info=validateAttachmentMetadata(String(body.file_name || ""),size); }
  catch(e) { if(e instanceof AttachmentInputError) throw new AttachmentServiceError(e.message,400); throw e; }
  // Read the exact immutable generation whose metadata was checked, with a hard
  // range bound even if object metadata unexpectedly disagrees.
  return withAttachmentWork(size,async()=>{
  const [bytes]=await articleAttachmentBucket().file(pendingPath,{generation:metadata.generation}).download({start:0,end:MAX_ATTACHMENT_BYTES});
  if(bytes.length!==size) throw new AttachmentServiceError("Upload size mismatch. Please upload again.",400);
  try { info=validateAttachment(info.name,bytes); }
  catch(e) { if(e instanceof AttachmentInputError) throw new AttachmentServiceError(e.message,400); throw e; }
  const extracted=await extractAttachmentText(info.extension,bytes);
  let initialOcr:Record<string, unknown>={};
  if(body.run_ocr===true) {
    if(!supportsOcr(info.mimeType))throw new AttachmentServiceError("OCR supports PDFs and images only.",400);
    const settings=await ocrSettings(user);
    if(!settings.ready)throw new AttachmentServiceError(settings.reason,400);
    initialOcr={model:settings.model,prompt:settings.prompt,pages:[],attempts:0,updated_at:new Date().toISOString()};
  }
  const path=`${user}/article-attachments/${id}`;
  await queryRows("INSERT INTO article_attachment_cleanup(storage_path,user_id,not_before) VALUES($1,$2,now()+interval '1 hour') ON CONFLICT DO NOTHING",[path,user]);
  const client=await getPool().connect();
  try {
    await client.query("BEGIN");
    if (agentNewsOnly) await requireActiveChannel(article,user,client);
    const parent=await client.query("SELECT id FROM articles WHERE id=$1 AND user_id=$2 FOR UPDATE",[article,user]);
    if(!parent.rows.length){throw new AttachmentServiceError("Article not found",404);}
    const previous=await client.query(`SELECT ${fields} FROM article_attachments WHERE id=$1 AND article_id=$2 AND user_id=$3`,[id,article,user]);
    if(previous.rows.length){
      // A racing completion may have reserved cleanup after the winner committed.
      // Never leave that reservation pointing at the now-published file.
      await client.query("DELETE FROM article_attachment_cleanup WHERE storage_path=$1",[path]);
      await client.query("COMMIT");
      return {attachment:previous.rows[0],created:false};
    }
    const count=await client.query("SELECT count(*)::int AS count FROM article_attachments WHERE article_id=$1 AND user_id=$2",[article,user]);
    if(count.rows[0].count>=MAX_ARTICLE_ATTACHMENTS){throw new AttachmentServiceError("An article can have at most 20 files.",409);}
    // Never publish the upload capability's object. Save only validated bytes
    // under a separate private path that the client cannot overwrite.
    await articleAttachmentBucket().file(path).save(bytes,{resumable:false,contentType:info.mimeType,metadata:{cacheControl:"private, no-store",contentDisposition:`attachment; filename*=UTF-8''${encodeURIComponent(info.name)}`},preconditionOpts:{ifGenerationMatch:0}});
    const result=await client.query(`INSERT INTO article_attachments(id,article_id,user_id,file_name,mime_type,size_bytes,storage_path,extracted_text,indexing_status,text_layout_version,ocr_status,ocr_state,ocr_next_attempt_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,CASE WHEN $11='queued' THEN now() ELSE NULL END) RETURNING ${fields}`,[id,article,user,info.name,info.mimeType,size,path,extracted.text,extracted.status,extracted.layoutVersion||0,body.run_ocr===true?"queued":"none",JSON.stringify(initialOcr)]);
    await client.query("DELETE FROM article_attachment_cleanup WHERE storage_path=$1",[path]);
    await client.query("COMMIT");
    return {attachment:result.rows[0],created:true};
  } catch(e) {
    await client.query("ROLLBACK").catch(()=>{});
    throw e; // durable outbox retains any uncommitted object for cleanup
  } finally {client.release();}
  }).catch(e=>{if(e instanceof AttachmentWorkError)throw new AttachmentServiceError(e.message,409);throw e;});
}
