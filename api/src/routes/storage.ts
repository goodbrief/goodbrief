/**
 * Storage proxy routes for private Cloud Storage objects.
 */
import { proxyBucket } from "../lib/storageBuckets.js";
import { Hono } from "hono";
import { Readable } from "stream";
import { once } from "node:events";
import { requireAuth } from "../middleware/auth.js";
import { CachedImageNotFound, readCachedImage } from "../lib/imageCache.js";
import { validateAttachment, AttachmentInputError } from "../lib/articleAttachments.js";
import { readPrivateObject } from "../lib/boundedStorage.js";

export const storageRoutes = new Hono();

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const PATH_TRAVERSAL_RE = /(^|\/)\.\.(\/|$)|\\|\0|^\//;

// Object keys start with the user ID. The API validates the logical bucket separately.
function gcsPath(_bucket: string, path: string): string {
  return path;
}

async function getStorage() {
  const { Storage } = await import("@google-cloud/storage");
  return new Storage();
}

// ─── Upload ─────────────────────────────────────────────────────────────────

storageRoutes.post("/upload", requireAuth, async (c) => {
  const userId = c.get("userId");

  // Pre-check Content-Length before parsing the multipart body so a 100 MB upload
  // doesn't get fully buffered just to be rejected.
  const cl = c.req.header("content-length");
  if (cl && parseInt(cl, 10) > MAX_UPLOAD_BYTES + 1024) {
    return c.json({ error: `Upload exceeds ${MAX_UPLOAD_BYTES} bytes` }, 413);
  }

  const formData = await c.req.formData();
  const file = formData.get("file") as File | null;
  const path = formData.get("path") as string | null;
  const bucket = formData.get("bucket") as string | null;

  if (!file || !path || !bucket) {
    return c.json({ error: "Missing file, path, or bucket" }, 400);
  }

  const bucketName = proxyBucket(bucket);

  if (file.size > MAX_UPLOAD_BYTES) {
    return c.json({ error: `File exceeds ${MAX_UPLOAD_BYTES} bytes` }, 413);
  }

  // Reject parent-dir segments, backslashes, null bytes, leading slash. The user-prefix
  // check below provides primary scoping; this is defense-in-depth against GCS object names
  // that confuse downstream readers.
  if (PATH_TRAVERSAL_RE.test(path)) {
    return c.json({ error: "Invalid path" }, 400);
  }

  const safePath = path.startsWith(`${userId}/`) ? path : `${userId}/${path}`;
  const fullPath = gcsPath(bucket, safePath);

  const storage = await getStorage();
  const gcsFile = storage.bucket(bucketName).file(fullPath);

  // ifGenerationMatch:0 = create-only. Blocks silent overwrite of an existing object
  // (defense-in-depth: a client bug or a malicious actor with valid creds can't clobber
  // an existing attachment without an explicit delete-then-upload sequence).
  const arrayBuffer = await file.arrayBuffer();
  let contentType = "application/octet-stream";
  try {
    // Imports may be ZIP note collections; never render those as active content.
    if (bucket === "imports" && /\.zip$/i.test(file.name)) {
      if (!Buffer.from(arrayBuffer).subarray(0,4).equals(Buffer.from([0x50,0x4b,3,4])))
        throw new AttachmentInputError("The file contents do not match its extension.");
      contentType = "application/zip";
    } else {
      contentType = validateAttachment(file.name.replace(/\.markdown$/i, ".md"), Buffer.from(arrayBuffer)).mimeType;
    }
  } catch (error) {
    if (error instanceof AttachmentInputError) return c.json({ error: error.message }, 400);
    throw error;
  }
  try {
    await gcsFile.save(Buffer.from(arrayBuffer), {
      contentType,
      metadata: { cacheControl: "private, no-store", contentDisposition: "attachment" },
      preconditionOpts: { ifGenerationMatch: 0 },
    });
  } catch (err: unknown) {
    if ((err as { code?: number | string })?.code === 412 || /Precondition Failed/i.test((err as Error)?.message || "")) {
      return c.json({ error: "An object already exists at that path" }, 409);
    }
    throw err;
  }

  return c.json({ path: safePath, fullPath });
});

// ─── Download ───────────────────────────────────────────────────────────────

storageRoutes.get("/download", requireAuth, async (c) => {
  // Authorization header only. The old ?token= query path (for <img src="">)
  // leaked the Firebase token via Cloud Run access logs + Referer; it was
  // removed once inline images moved to V4 signed URLs (2026-06-12). The sole
  // remaining caller is AttachmentViewer's downloadFile(), which sends the
  // bearer in the header.
  const userId = c.get("userId");
  if (!userId) return c.json({ error: "A user account is required" }, 403);

  const bucket = c.req.query("bucket");
  const path = c.req.query("path");

  if (!bucket || !path) {
    return c.json({ error: "Missing bucket or path" }, 400);
  }

  // SECURITY: Ensure the file path belongs to the authenticated user
  if (PATH_TRAVERSAL_RE.test(path) || !path.startsWith(`${userId}/`)) {
    return c.json({ error: "Forbidden" }, 403);
  }

  const bucketName = proxyBucket(bucket);

  const fullPath = gcsPath(bucket, path);
  const storage = await getStorage();
  const gcsFile = storage.bucket(bucketName).file(fullPath);

  const [exists] = await gcsFile.exists();
  if (!exists) return c.json({ error: "File not found" }, 404);

  const [metadata] = await gcsFile.getMetadata();
  if (Number(metadata.size) > MAX_UPLOAD_BYTES) return c.json({ error: "Use a signed download for this file." }, 413);
  const buffer = await readPrivateObject(gcsFile, MAX_UPLOAD_BYTES);
  let contentType = "application/octet-stream";
  try { contentType = validateAttachment(path.split("/").pop() || "", buffer).mimeType; }
  catch { /* Legacy arbitrary types are download-only, never trusted HTML. */ }

  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(buffer.length),
      "Content-Disposition": "attachment",
      "Cache-Control": "private, no-store",
    },
  });
});

// ─── Signed URL (V4) ────────────────────────────────────────────────────────
// Returns a short-lived V4 signed GCS URL for an object the caller owns. Avoids
// the ?token= URL leak (Cloud Run access logs + Referer header). Use this for
// <img src="">, audio src="", and download buttons going forward. The /download
// endpoint stays for back-compat for ~30 days; remove after frontend migrates.

storageRoutes.get("/signed-url", requireAuth, async (c) => {
  const userId = c.get("userId");
  const bucket = c.req.query("bucket");
  const path = c.req.query("path");
  const ttlSecRaw = c.req.query("ttl");

  if (!bucket || !path) {
    return c.json({ error: "Missing bucket or path" }, 400);
  }
  const bucketName = proxyBucket(bucket);

  if (PATH_TRAVERSAL_RE.test(path)) {
    return c.json({ error: "Invalid path" }, 400);
  }
  if (!path.startsWith(`${userId}/`)) {
    return c.json({ error: "Forbidden" }, 403);
  }

  // Cap TTL at 1h to bound leak window. Default 1h (long enough for browser caches
  // of <img> tags; shorter TTLs would make the cache useless).
  const ttlSec = Math.min(Math.max(parseInt(ttlSecRaw || "3600", 10) || 3600, 60), 3600);

  const fullPath = gcsPath(bucket, path);
  const storage = await getStorage();
  const file = storage.bucket(bucketName).file(fullPath);
  const [exists] = await file.exists();
  if (!exists) return c.json({ error: "File not found" }, 404);

  const [url] = await file.getSignedUrl({
    version: "v4",
    action: "read",
    expires: Date.now() + ttlSec * 1000,
  });

  return c.json({ url, expiresAt: Date.now() + ttlSec * 1000, ttlSec });
});

// ─── Public cached-image proxy ──────────────────────────────────────────────
// Existing article and recap URLs use the source hash and raster extension.

const cachedImageHeaders = {
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "X-Content-Type-Options": "nosniff",
  "cache-control": "no-store",
};

storageRoutes.get("/cached-image/:filename", async (c) => {
  const filename = c.req.param("filename") || "";
  const m = filename.match(/^([a-f0-9]{40})(\.[a-z]+)$/i);
  if (!m) return c.json({ error: "bad filename" }, 400, cachedImageHeaders);
  try {
    const { stream, contentType } = await readCachedImage(m[1], m[2].toLowerCase());
    // Wait for the pinned storage read to open before publishing immutable headers.
    if (!stream.readableLength) await once(stream, "readable");
    if (!stream.readableLength) return c.json({ error: "Image storage unavailable" }, 503, cachedImageHeaders);
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: 200,
      headers: {
        ...cachedImageHeaders,
        "content-disposition": "inline",
        "content-type": contentType,
        "cache-control": "public, max-age=2592000, immutable",
      },
    });
  } catch (error) {
    if (error instanceof CachedImageNotFound || (error as { code?: number })?.code === 404) {
      return c.json({ error: "not found" }, 404, cachedImageHeaders);
    }
    return c.json({ error: "Image storage unavailable" }, 503, cachedImageHeaders);
  }
});

// ─── Delete ─────────────────────────────────────────────────────────────────

storageRoutes.post("/delete", requireAuth, async (c) => {
  const userId = c.get("userId");
  const { bucket, paths } = await c.req.json();

  if (!bucket || !Array.isArray(paths)) {
    return c.json({ error: "Missing bucket or paths" }, 400);
  }

  const bucketName = proxyBucket(bucket);

  const storage = await getStorage();
  const physicalBucket = storage.bucket(bucketName);
  const deleted: string[] = [];

  for (const p of paths) {
    // Security: only allow deleting own files
    if (!p.startsWith(`${userId}/`)) continue;
    const fullPath = gcsPath(bucket, p);
    try {
      await physicalBucket.file(fullPath).delete();
      deleted.push(p);
    } catch {
      // ignore missing files
    }
  }

  return c.json({ deleted });
});
