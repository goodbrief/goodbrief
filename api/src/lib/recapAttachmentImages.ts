import { queryRows, queryOne } from "./db.js";
import { articleAttachmentBucket } from "./articleAttachmentStorage.js";
import { detectRasterType, rasterExtension } from "./rasterImage.js";
import { recapAttachmentPath, parseRecapAttachmentPath } from "./recapAttachmentPath.js";
import type { RecapItem } from "../recapModules/types.js";

const maxImageBytes = 4 * 1024 * 1024;
const maxEmailBytes = 12 * 1024 * 1024;
const ownedImages = `FROM article_attachments t
  JOIN articles a ON a.id=t.article_id AND a.user_id=t.user_id
  WHERE t.user_id=$1 AND t.storage_path=t.user_id||'/article-attachments/'||t.id::text
    AND t.mime_type IN ('image/png','image/jpeg','image/webp') AND t.size_bytes BETWEEN 1 AND $3`;

export async function withRecapAttachments(user: string, items: RecapItem[]): Promise<RecapItem[]> {
  const parent = (item: RecapItem) => item.record_type === "attachment" ? item.parent_article_id
    : !item.record_type || item.record_type === "article" ? item.id : undefined;
  const ids = [...new Set(items.map(parent).filter(id => typeof id === "string"))];
  const byArticle = new Map<string, { id: string; url: string; alt: string }[]>();
  if (ids.length) {
    const rows = await queryRows<{id: string; article_id: string; file_name: string}>(
      `SELECT t.id,t.article_id,t.file_name ${ownedImages} AND a.id=ANY($2::uuid[]) ORDER BY t.created_at,t.id`,
      [user, ids, maxImageBytes]);
    for (const row of rows) {
      const photos = byArticle.get(row.article_id) ?? [];
      photos.push({ id: row.id, url: recapAttachmentPath(row.article_id, row.id), alt: row.file_name });
      byArticle.set(row.article_id, photos);
    }
  }
  return items.map(item => {
    const photos = byArticle.get(String(parent(item))) ?? [];
    return { ...item, attachments: item.record_type === "attachment" ? photos.filter(p => p.id === item.id) : photos };
  });
}

export async function readRecapAttachment(user: string, article: string, attachment: string, remaining = maxImageBytes) {
  const row = await queryOne<{ size_bytes: number; mime_type: string }>(
    `SELECT t.size_bytes,t.mime_type ${ownedImages} AND a.id=$2 AND t.id=$4`,
    [user, article, Math.min(maxImageBytes, remaining), attachment]);
  if (!row) return null;
  const size = Number(row.size_bytes);
  try {
    const bucket = articleAttachmentBucket();
    const path = `${user}/article-attachments/${attachment}`;
    const [metadata] = await bucket.file(path).getMetadata();
    if (Number(metadata.size) !== size || !metadata.generation ||
      (metadata.contentEncoding && metadata.contentEncoding !== "identity")) return null;
    const file = bucket.file(path, { generation: metadata.generation });
    const [bytes] = await file.download({ start: 0, end: size - 1, decompress: false });
    const type = detectRasterType(bytes);
    if (bytes.length === size && type && type === row.mime_type) return { bytes, type };
  } catch {
    console.warn("Recap attachment image unavailable");
  }
  return null;
}

export function recapEmailImages(user: string) {
  const attachments: { content_id: string; content: string; content_type: string; filename: string }[] = [];
  const resolved = new Map<string, string | null>();
  let remaining = maxEmailBytes;
  async function resolve(url: string) {
    const path = parseRecapAttachmentPath(url);
    if (!path) return url;
    if (resolved.has(url)) return resolved.get(url);
    if (!remaining || resolved.size >= 48) return null;
    resolved.set(url, null);
    try {
      const image = await readRecapAttachment(user, path.article, path.attachment, remaining);
      if (image) {
        const cid = `recap-image-${attachments.length + 1}`;
        attachments.push({ content_id: cid, content_type: image.type, content: image.bytes.toString("base64"),
          filename: cid + rasterExtension(image.type) });
        remaining -= image.bytes.length;
        resolved.set(url, "cid:" + cid);
      }
    } catch {
      console.warn("Recap email attachment lookup unavailable");
    }
    return resolved.get(url);
  }
  return { resolve, attachments };
}
