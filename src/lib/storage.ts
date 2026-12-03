import { errorMessage } from "@/lib/errorMessage";
/**
 * Accesses private files through the Cloud Storage API routes.
 * Storage operations return the result and error to the caller.
 */
import { http } from "@/lib/http";
import { getIdToken } from "@/lib/firebase-auth";

const API_URL: string = import.meta.env.VITE_API_URL || "";

export type StorageError = { message: string };

/**
 * Upload a file via multipart form. The server prefixes the path with the
 * authed user's id when missing and is create-only (409 if an object already
 * exists at that path). `_opts` (e.g. `{ upsert: true }`) is accepted for
 * call-site compatibility but ignored — the shim ignored it too, and the
 * server does not support overwrite.
 */
export async function uploadFile(
  bucket: string,
  path: string,
  file: File | Blob,
  _opts?: { upsert?: boolean; contentType?: string },
): Promise<{ data: { path: string; fullPath: string } | null; error: StorageError | null }> {
  try {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("path", path);
    formData.append("bucket", bucket);
    const data = await http.post<{ path: string; fullPath: string }>(
      "/api/storage/upload",
      formData,
    );
    return { data, error: null };
  } catch (err: unknown) {
    return { data: null, error: { message: errorMessage(err) } };
  }
}

/** Download an object as a Blob (binary — bypasses the JSON http client). */
export async function downloadFile(
  bucket: string,
  path: string,
): Promise<{ data: Blob | null; error: StorageError | null }> {
  try {
    const token = await getIdToken();
    if (!token) throw new Error("Not authenticated");
    const res = await fetch(
      `${API_URL}/api/storage/download?bucket=${encodeURIComponent(bucket)}&path=${encodeURIComponent(path)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) throw new Error(await res.text());
    const blob = await res.blob();
    return { data: blob, error: null };
  } catch (err: unknown) {
    return { data: null, error: { message: errorMessage(err) } };
  }
}

/**
 * Delete objects. Paths not owned by the caller are silently skipped
 * server-side; `data.deleted` lists what was actually removed.
 */
export async function removeFiles(
  bucket: string,
  paths: string[],
): Promise<{ data: { deleted: string[] } | null; error: StorageError | null }> {
  try {
    const data = await http.post<{ deleted: string[] }>("/api/storage/delete", {
      bucket,
      paths,
    });
    return { data, error: null };
  } catch (err: unknown) {
    return { data: null, error: { message: errorMessage(err) } };
  }
}

/**
 * V4 signed GCS URL (server-signed, short-lived). Replaces the prior
 * ?token=<firebaseToken> path which leaked the token via Cloud Run access
 * logs and the Referer header. TTL clamped client-side to the server's
 * 60s..1h bounds, default 1h.
 */
export async function createSignedUrl(
  bucket: string,
  path: string,
  expiresIn: number,
): Promise<{ data: { signedUrl: string } | null; error: StorageError | null }> {
  try {
    const ttl = Math.min(Math.max(expiresIn || 3600, 60), 3600);
    const data = await http.get<{ url: string }>("/api/storage/signed-url", {
      query: { bucket, path, ttl },
    });
    return { data: { signedUrl: data.url }, error: null };
  } catch (err: unknown) {
    return { data: null, error: { message: errorMessage(err) } };
  }
}

/**
 * Public URL for an object — kept for parity with the shim's getPublicUrl.
 * NOTE: there is currently NO /api/storage/public route on the server and no
 * frontend caller; this URL would 404 if used. Kept only so the storage
 * surface mirrors the shim 1:1 during the migration.
 */
export function getPublicUrl(bucket: string, path: string): { data: { publicUrl: string } } {
  return {
    data: {
      publicUrl: `${API_URL}/api/storage/public?bucket=${encodeURIComponent(bucket)}&path=${encodeURIComponent(path)}`,
    },
  };
}
