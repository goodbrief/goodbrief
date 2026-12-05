import { configuredImportUploadBucket, storageBuckets } from "./storageBuckets.js";
import { c0Controls } from "./controlCharacters.js";
import crypto from "node:crypto";
import { Storage } from "@google-cloud/storage";
import { getPool, queryRows } from "./db.js";
import { lockMcpOwner } from "./delegatedAccess.js";
import { getAuth } from "./firebase.js";
const invalidIdChars = new RegExp(String.raw`[${c0Controls}/]`);


/**
 * Tables the runtime role deletes directly by user_id, children first.
 * Discovery skips tables absent from older or optional schemas.
 */
export const USER_TABLE_DELETE_ORDER = [
  "adapter_view_cache",
  "adapter_issue_copy_children",
  "adapter_record_values",
  "adapter_record_observations",
  "adapter_records",
  "adapter_runs",
  "feed_adapter_bindings",
  "adapter_audit_events",
  "adapter_confirmation_receipts",
  "adapter_model_reservations",
  "adapter_definitions",
  "x_api_usage_daily",
  "x_api_work",
  "auth_security_challenges",
  "auth_totp_factors",
  "auth_passkeys",
  "source_health_reports",
  "source_health_events",
  "source_health_daily",
  "source_health_work",
  "source_health_settings",
  "mcp_usage",
  "mcp_oauth_codes",
  "mcp_oauth_tokens",
  "mcp_user_settings",
  "article_comments",
  "entry_articles",
  "entry_values",
  "dataset_articles",
  "dataset_entries",
  "dataset_fields",
  "dataset_automations",
  "datasets",
  "story_articles",
  "story_runs",
  "story_config_history",
  "story_chat_messages",
  "story_metric_values",
  "story_summary_history",
  "crawler_data_points",
  "real_estate_listings",
  "newsletter_raw_emails",
  "podcast_transcripts",
  "publication_issues",
  "article_attachments",
  "articles",
  "article_attachment_cleanup",
  "feeds",
  "tags",
  "stories",
  "recap_module_revisions",
  "recap_modules",
  "recap_editions",
  "digests",
  "story_clusters",
  "llm_usage",
  "prompt_history",
  "error_logs",
  "user_roles",
  "profiles",
] as const;

/** The runtime role lacks DELETE on these tables. Deleting a definition
 * cascades to both its versions and proposals in the same statement, including
 * their current/confirmed version references. Deleting the profile clears budgets.
 */
export const CASCADE_DELETED_USER_TABLES = [
  "adapter_definition_versions",
  "adapter_proposals",
  "adapter_model_budgets",
] as const;

export type AccountDeletionResult = {
  database: Record<string, number>;
  storage: Record<string, number>;
  firebase: number;
};

export function findUnhandledUserTables(actualTables: string[]): string[] {
  const handled = new Set<string>([...USER_TABLE_DELETE_ORDER, ...CASCADE_DELETED_USER_TABLES]);
  return actualTables.filter((table) => !handled.has(table)).sort();
}

export function deletionAuditId(userId: string): string {
  return crypto.createHash("sha256").update(userId).digest("hex").slice(0, 16);
}

export function scrubFirebaseBackup(payload: { users?: Record<string, unknown>[]; user_count?: number; [key: string]: unknown }, userId: string): { payload: { users?: Record<string, unknown>[]; user_count?: number; [key: string]: unknown }; removed: number } {
  if (!Array.isArray(payload?.users)) return { payload, removed: 0 };
  const users = payload.users.filter((user) => user?.uid !== userId);
  return {
    payload: { ...payload, users, user_count: users.length },
    removed: payload.users.length - users.length,
  };
}

export function userIdDeletionPredicate(dataType: string, userId: string): string | null {
  if (dataType !== "uuid") return "user_id = $1";
  const isUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(userId);
  return isUuid ? "user_id = $1::uuid" : null;
}

type UserTable = { table_name: string; data_type: string };

async function listUserTables(): Promise<UserTable[]> {
  return queryRows<UserTable>(
    `SELECT table_name, data_type
       FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'user_id'
      ORDER BY table_name`,
  );
}

async function deleteUserStorage(userId: string): Promise<Record<string, number>> {
  const storage = new Storage();
  const prefix = `${userId}/`;
  const bucketNames = new Set([
    storageBuckets.articleAttachments(),
    storageBuckets.audio(),
  ]);
  const importUploads = configuredImportUploadBucket();
  if (importUploads) bucketNames.add(importUploads);
  const backupName = storageBuckets.backups();
  const results: Record<string, number> = {};

  for (const bucketName of bucketNames) {
    const [files] = await storage.bucket(bucketName).getFiles({ prefix, versions: true });

    // versions:true returns generation-scoped File objects. Delete every live
    // and noncurrent generation, rather than only hiding the current object.
    for (let offset = 0; offset < files.length; offset += 10) {
      await Promise.all(files.slice(offset, offset + 10).map(async (file) => {
        try {
          await file.delete();
        } catch (error: unknown) {
          if ((error as { code?: number | string })?.code !== 404) throw error;
        }
      }));
    }
    results[bucketName] = files.length;
  }

  // The daily Firebase directory export is intentionally long-lived disaster recovery.
  // Rewrite every live backup that contains this UID so account erasure does
  // not leave the identity in the ordinary 365-day backup set. GCS soft-delete
  // may retain the replaced generation for its bucket-level seven-day window.
  const backups = storage.bucket(backupName);
  const [authBackups] = await backups.getFiles({ prefix: "firebase-auth/" });
  let scrubbedRecords = 0;
  let rewrittenFiles = 0;
  for (const file of authBackups) {
    const [buffer] = await file.download();
    const scrubbed = scrubFirebaseBackup(JSON.parse(buffer.toString("utf8")), userId);
    if (!scrubbed.removed) continue;

    const [metadata] = await file.getMetadata();
    await file.save(JSON.stringify(scrubbed.payload, null, 2), {
      contentType: "application/json",
      metadata: { cacheControl: "no-store" },
      preconditionOpts: { ifGenerationMatch: Number(metadata.generation) },
    });
    scrubbedRecords += scrubbed.removed;
    rewrittenFiles += 1;
  }
  results[`${backupName}/firebase-auth-records`] = scrubbedRecords;
  results[`${backupName}/firebase-auth-files`] = rewrittenFiles;

  return results;
}

/** Purge active storage, database rows, and finally the Firebase identity. */
export async function deleteUserAccount(userId: string): Promise<AccountDeletionResult> {
  if (!userId || userId.length > 128 || invalidIdChars.test(userId)) {
    throw new Error("Invalid user id");
  }

  const actualTables = await listUserTables();
  const unhandled = findUnhandledUserTables(actualTables.map((table) => table.table_name));
  if (unhandled.length) {
    throw new Error(`Account deletion is not configured for user tables: ${unhandled.join(", ")}`);
  }

  // Storage goes first so a DB failure cannot leave inaccessible orphaned
  // files. The subsequent DB work remains all-or-nothing.
  const storage = await deleteUserStorage(userId);
  const database: Record<string, number> = {};
  const actualByName = new Map(actualTables.map((table) => [table.table_name, table]));
  const client = await getPool().connect();

  try {
    await client.query("BEGIN");
    const profile = actualByName.get("profiles");
    if (profile && userIdDeletionPredicate(profile.data_type, userId)) await lockMcpOwner(client, userId);
    const articleTags = await client.query(
      `DELETE FROM article_tags WHERE article_id IN (SELECT id FROM articles WHERE user_id = $1)`,
      [userId],
    );
    database.article_tags = articleTags.rowCount || 0;

    for (const table of USER_TABLE_DELETE_ORDER) {
      const schema = actualByName.get(table);
      if (!schema) continue;
      // A handful of legacy tables can still be UUID-typed. A Firebase-native
      // UID can never be present in such a column, so skip it without asking
      // PostgreSQL to perform an invalid text-to-UUID cast.
      const predicate = userIdDeletionPredicate(schema.data_type, userId);
      if (!predicate) {
        database[table] = 0;
        continue;
      }
      const result = await client.query(`DELETE FROM ${table} WHERE ${predicate}`, [userId]);
      database[table] = result.rowCount || 0;
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  let firebase = 0;
  try {
    await getAuth().deleteUser(userId);
    firebase = 1;
  } catch (error: unknown) {
    if ((error as { code?: number | string })?.code !== "auth/user-not-found") throw error;
  }

  return { database, storage, firebase };
}
