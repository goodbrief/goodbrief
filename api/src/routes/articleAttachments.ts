import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { requireAuth } from "../middleware/auth.js";
import { getPool, queryOne, queryRows } from "../lib/db.js";
import { AttachmentServiceError, createAttachmentUpload, completeAttachmentUpload } from "../lib/articleAttachmentUploads.js";
import { AttachmentInputError, validateAttachment, extractAttachmentText, MAX_ARTICLE_ATTACHMENTS } from "../lib/articleAttachments.js";
import { articleAttachmentBucket, cleanupArticleAttachments } from "../lib/articleAttachmentStorage.js";
import { readRecapAttachment } from "../lib/recapAttachmentImages.js";
import { getAttachmentPreview } from "../lib/attachmentPreview.js";
import { cancelOcr, getOcrStatus, ocrSettings, OCR_PUBLIC_FIELDS, OcrNotFoundError, processOcr, queueOcr } from "../lib/attachmentOcr.js";
import { OcrInputError } from "../lib/attachmentOcrInput.js";
import { AttachmentWorkError, withAttachmentWork } from "../lib/attachmentWork.js";

export const articleAttachmentRoutes = new Hono();
const fields=`id,article_id,file_name,mime_type,size_bytes,indexing_status,created_at,text_layout_version,${OCR_PUBLIC_FIELDS}`;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
articleAttachmentRoutes.use("*",requireAuth);
articleAttachmentRoutes.use("*",async(c,next)=>{
  if(!c.get("userId"))return c.json({error:"A user account is required"},403);
  await next();
});
articleAttachmentRoutes.use("/:articleId/attachments/*",async(c,next)=>{
  if(!uuid.test(c.req.param("articleId")||""))return c.json({error:"Invalid article ID"},400);
  await next();
});
articleAttachmentRoutes.use("/:articleId/attachments",async(c,next)=>{
  if(!uuid.test(c.req.param("articleId")||""))return c.json({error:"Invalid article ID"},400);
  await next();
});
const ownedArticle=(id:string,user:string)=>queryOne("SELECT id FROM articles WHERE id=$1 AND user_id=$2",[id,user]);

articleAttachmentRoutes.get("/attachment-ocr-settings",async c=>{
  const {model,ready,reason}=await ocrSettings(c.get("userId"));
  c.header("Cache-Control","private, no-store");
  return c.json({model,ready,reason});
});

articleAttachmentRoutes.on(["GET","POST"],"/:articleId/attachments/:id/ocr/:action",bodyLimit({maxSize:4096}),async c=>{
  const user=c.get("userId"),article=c.req.param("articleId"),id=c.req.param("id"),action=c.req.param("action");
  if(!uuid.test(id)) return c.json({error:"File not found"},404);
  if(c.req.method==="GET"&&action!=="status")return c.json({error:"Unknown OCR action"},404);
  try {
    const result=action==="status"?await getOcrStatus(user,id,article)
      :action==="start"?await queueOcr(user,id,article)
      :action==="process"?await processOcr(user,id,article)
      :action==="cancel"?await cancelOcr(user,id,article):null;
    if(!result)return c.json({error:"File not found"},404);
    c.header("Cache-Control","private, no-store");return c.json(result);
  }catch(e){
    if(e instanceof OcrNotFoundError)return c.json({error:"File not found"},404);
    if(e instanceof OcrInputError)return c.json({error:e.message},400);
    throw e;
  }
});

articleAttachmentRoutes.get("/:articleId/attachments",async c=>{
  const user=c.get("userId"),article=c.req.param("articleId");
  if(!await ownedArticle(article,user))return c.json({error:"Article not found"},404);
  return c.json(await queryRows(`SELECT ${fields} FROM article_attachments WHERE article_id=$1 AND user_id=$2 ORDER BY created_at,id`,[article,user]));
});

// Compatibility for already-open clients. Large files use direct storage PUT
// below: Cloud Run's HTTP/1 body limit cannot transport a 100 MiB multipart file.
articleAttachmentRoutes.post("/:articleId/attachments",bodyLimit({maxSize:10*1024*1024+65536,onError:c=>c.json({error:"Large files require the updated uploader. Refresh GoodBrief and try again."},413)}),async c=>{
  const user=c.get("userId"),article=c.req.param("articleId");
  if(!await ownedArticle(article,user))return c.json({error:"Article not found"},404);
  const form=await c.req.formData();const file=form.get("file");
  if(!file || typeof file==="string")return c.json({error:"Choose a file to attach."},400);
  try { return await withAttachmentWork(file.size, async () => {
  const bytes=Buffer.from(await file.arrayBuffer());
  let info;
  try{info=validateAttachment(file.name,bytes);}catch(e){if(e instanceof AttachmentInputError)return c.json({error:e.message},400);throw e;}
  const extracted=await extractAttachmentText(info.extension,bytes);
  const id=randomUUID(),path=`${user}/article-attachments/${id}`;
  // Reserve cleanup BEFORE storing bytes, so a killed upload cannot orphan a
  // permanent blob. Finalization removes this reservation atomically with INSERT.
  await queryRows("INSERT INTO article_attachment_cleanup(storage_path,user_id,not_before) VALUES($1,$2,now()+interval '1 hour')",[path,user]);
  const client=await getPool().connect();let saved=false;
  try {
    await client.query("BEGIN");
    const parent=await client.query("SELECT id FROM articles WHERE id=$1 AND user_id=$2 FOR UPDATE",[article,user]);
    if(!parent.rows.length){await client.query("ROLLBACK");return c.json({error:"Article not found"},404);}
    const count=await client.query("SELECT count(*)::int AS count FROM article_attachments WHERE article_id=$1 AND user_id=$2",[article,user]);
    if(count.rows[0].count>=MAX_ARTICLE_ATTACHMENTS){await client.query("ROLLBACK");return c.json({error:"An article can have at most 20 files. Remove one before adding another."},409);}
    await articleAttachmentBucket().file(path).save(bytes,{resumable:false,contentType:info.mimeType,metadata:{cacheControl:"private, no-store",contentDisposition:`attachment; filename*=UTF-8''${encodeURIComponent(info.name)}`},preconditionOpts:{ifGenerationMatch:0}});
    saved=true;
    const result=await client.query(`INSERT INTO article_attachments(id,article_id,user_id,file_name,mime_type,size_bytes,storage_path,extracted_text,indexing_status,text_layout_version)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING ${fields}`,[id,article,user,info.name,info.mimeType,bytes.length,path,extracted.text,extracted.status,extracted.layoutVersion||0]);
    await client.query("DELETE FROM article_attachment_cleanup WHERE storage_path=$1",[path]);
    await client.query("COMMIT");return c.json(result.rows[0],201);
  }catch(e){
    await client.query("ROLLBACK").catch(()=>{});
    if(saved)await articleAttachmentBucket().file(path).delete({ignoreNotFound:true}).catch(()=>{});
    throw e;
  }finally{client.release();}
  }); } catch (error) {
    if (error instanceof AttachmentWorkError) return c.json({ error: error.message }, 429);
    throw error;
  }
});

articleAttachmentRoutes.post("/:articleId/attachments/upload-url", bodyLimit({maxSize:4096}), async c => {
  try {
    const result=await createAttachmentUpload(c.get("userId"),c.req.param("articleId"),await c.req.json().catch(()=>({})));
    c.header("Cache-Control","private, no-store");
    return c.json(result);
  } catch(e) {
    if(e instanceof AttachmentServiceError) return c.json({error:e.message},e.status);
    throw e;
  }
});

articleAttachmentRoutes.post("/:articleId/attachments/:id/complete", bodyLimit({maxSize:4096}), async c => {
  try {
    const result=await completeAttachmentUpload(c.get("userId"),c.req.param("articleId"),c.req.param("id"),await c.req.json().catch(()=>({})));
    c.header("Cache-Control","private, no-store");
    return c.json(result.attachment,result.created?201:200);
  } catch(e) {
    if(e instanceof AttachmentServiceError) return c.json({error:e.message},e.status);
    throw e;
  }
});

async function ownedFile(article:string,id:string,user:string){
  if(!uuid.test(id))return null;
  return queryOne(`SELECT x.file_name, x.mime_type, x.storage_path, x.size_bytes, x.ocr_status, a.content_source AS parent_source
    FROM article_attachments x JOIN articles a ON a.id=x.article_id AND a.user_id=$3
    WHERE x.article_id=$1 AND x.id=$2 AND x.user_id=$3
      AND x.storage_path=$3||'/article-attachments/'||x.id::text`,[article,id,user]);
}
articleAttachmentRoutes.get("/:articleId/attachments/:id/preview",async c=>{
  if(!uuid.test(c.req.param("id"))) return c.json({error:"File not found"},404);
  const offset=c.req.query("offset"),query=c.req.query("query")||"",revision=c.req.query("revision");
  if(query.length>500 || (offset!==undefined && (!/^\d+$/.test(offset)||Number(offset)>1_000_000)) || (revision && !/^[a-f0-9]{20}$/.test(revision)))
    return c.json({error:"Invalid preview location or query"},400);
  try {
    const preview=await getAttachmentPreview(c.get("userId"),c.req.param("id"),{article:c.req.param("articleId"),query,offset:offset===undefined?undefined:Number(offset),revision});
    c.header("Cache-Control","private, no-store");
    return c.json(preview);
  } catch(e) {if(e instanceof Error && e.message==="File not found") return c.json({error:e.message},404);throw e;}
});
articleAttachmentRoutes.get("/:articleId/attachments/:id/recap-image", async c => {
  c.header("Cache-Control", "private, no-store");
  const id = c.req.param("id");
  const image = uuid.test(id) && await readRecapAttachment(c.get("userId"), c.req.param("articleId"), id);
  if (!image) return c.json({ error: "File not found" }, 404);
  c.header("Content-Type", image.type);
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Content-Security-Policy", "sandbox; default-src 'none'");
  return c.body(new Uint8Array(image.bytes));
});
articleAttachmentRoutes.get("/:articleId/attachments/:id/inline-image", async c => {
  const file = await ownedFile(c.req.param("articleId"), c.req.param("id"), c.get("userId"));
  if (file?.parent_source !== "agent_news" || !["image/png", "image/jpeg", "image/webp"].includes(file.mime_type)) {
    return c.json({ error: "File not found" }, 404);
  }
  c.header("Cache-Control", "private, no-store");
  try {
    const [url] = await articleAttachmentBucket().file(file.storage_path).getSignedUrl({
      version: "v4", action: "read", expires: Date.now() + 5 * 60_000,
      responseType: file.mime_type, responseDisposition: "inline",
    });
    return c.json({ url });
  } catch {
    // The global error handler records exceptions. Keep provider details private.
    throw new Error("Could not sign the article attachment image");
  }
});
articleAttachmentRoutes.get("/:articleId/attachments/:id/download",async c=>{
  const file=await ownedFile(c.req.param("articleId"),c.req.param("id"),c.get("userId"));
  if(!file)return c.json({error:"File not found"},404);
  const stream=articleAttachmentBucket().file(file.storage_path).createReadStream();
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>,{headers:{"Content-Type":file.mime_type,
    "Content-Disposition":`attachment; filename*=UTF-8''${encodeURIComponent(file.file_name)}`,"Cache-Control":"private, no-store",
    "X-Content-Type-Options":"nosniff","Content-Security-Policy":"sandbox; default-src 'none'"}});
});
articleAttachmentRoutes.post("/:articleId/attachments/:id/reindex",async c=>{
  const user=c.get("userId"),article=c.req.param("articleId"),id=c.req.param("id");
  const file=await ownedFile(article,id,user);
  if(!file)return c.json({error:"File not found"},404);
  if(file.ocr_status&&file.ocr_status!=="none")return c.json({error:"This file has OCR work. Use its OCR controls to preserve saved pages."},409);
  return withAttachmentWork(Number(file.size_bytes),async()=>{
  const [bytes]=await articleAttachmentBucket().file(file.storage_path).download({start:0,end:Number(file.size_bytes)});
  if(bytes.length!==Number(file.size_bytes))return c.json({error:"Stored file size mismatch"},409);
  const info=validateAttachment(file.file_name,bytes);
  const extracted=await extractAttachmentText(info.extension,bytes);
  const result=await queryOne(`UPDATE article_attachments SET extracted_text=$1,indexing_status=$2,text_layout_version=$6
    WHERE id=$3 AND article_id=$4 AND user_id=$5 AND ocr_status='none' RETURNING ${fields}`,[extracted.text,extracted.status,id,article,user,extracted.layoutVersion||0]);
  if(!result)return c.json({error:"File not found"},404);
  return c.json(result);
  }).catch(e=>{if(e instanceof AttachmentWorkError)return c.json({error:e.message},409);throw e;});
});
articleAttachmentRoutes.delete("/:articleId/attachments/:id",async c=>{
  const user=c.get("userId"),article=c.req.param("articleId"),id=c.req.param("id");
  if(!await ownedFile(article,id,user))return c.json({error:"File not found"},404);
  await queryRows("DELETE FROM article_attachments WHERE id=$1 AND article_id=$2 AND user_id=$3",[id,article,user]);
  await cleanupArticleAttachments(user);
  return c.json({deleted:true});
});
