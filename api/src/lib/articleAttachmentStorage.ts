import { storageBuckets } from "./storageBuckets.js";
import { Storage } from "@google-cloud/storage";
import { getPool } from "./db.js";

let storage: Storage | undefined;
export function articleAttachmentBucket() {
  storage ??= new Storage();
  return storage.bucket(storageBuckets.articleAttachments());
}

/** Trigger-backed outbox covers every deletion route, including feed cascades.
 * Metadata/search access disappears immediately; blob cleanup retries hourly. */
export async function cleanupArticleAttachments(userId?: string) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const rows = await client.query(`SELECT storage_path,user_id FROM article_attachment_cleanup
      WHERE not_before<=now() ${userId ? "AND user_id=$1" : ""}
      ORDER BY created_at LIMIT 20 FOR UPDATE SKIP LOCKED`, userId ? [userId] : []);
    for (const row of rows.rows) {
      if (!row.storage_path.startsWith(`${row.user_id}/article-attachments/`)) continue;
      try {
        // A concurrent completion can reserve cleanup just after another request
        // published the file. Even if that request crashes, never erase live data.
        const live = await client.query("SELECT id FROM article_attachments WHERE storage_path=$1 AND user_id=$2 LIMIT 1", [row.storage_path,row.user_id]);
        if (!live.rows.length) await articleAttachmentBucket().file(row.storage_path).delete({ignoreNotFound:true});
        await client.query("DELETE FROM article_attachment_cleanup WHERE storage_path=$1", [row.storage_path]);
      } catch { /* retain for next pass; never log file content or private URLs */ }
    }
    await client.query("COMMIT");
  } catch {
    await client.query("ROLLBACK").catch(() => {});
    console.warn("Article attachment cleanup deferred");
  } finally { client.release(); }
}
