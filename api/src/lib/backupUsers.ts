import { storageBuckets } from "./storageBuckets.js";
import { getAuth } from "./firebase.js";
import { collectAuthRecovery } from "./firebaseBackup.js";
import { encryptAuthRecovery } from "./authRecoveryEncryption.js";
import type { logError } from "./errorLogger.js";

// Only the API persists audit records in the application database.
// Both entry points emit the same bounded completion and failure logs.
export async function backupUsers(apiAudit?: { log: typeof logError; requestIp: string | null }) {
  let stage: "list-identities" | "write-directory" | "export-credentials" | "encrypt-credentials" | "write-encrypted-snapshot" = "list-identities";
  try {
    const backups = storageBuckets.backups();
    const vault = storageBuckets.recoveryVault();
    const users = [];
    let nextPageToken: string | undefined;
    do {
      const result = await getAuth().listUsers(1000, nextPageToken);
      for (const u of result.users) {
        users.push({
          uid: u.uid,
          email: u.email || null,
          email_verified: u.emailVerified,
          display_name: u.displayName || null,
          disabled: u.disabled,
          created_at: u.metadata.creationTime,
          last_sign_in: u.metadata.lastSignInTime || null,
          providers: u.providerData.map((p) => p.providerId),
        });
      }
      nextPageToken = result.pageToken;
    } while (nextPageToken);

    stage = "write-directory";
    const { Storage } = await import("@google-cloud/storage");
    const storage = new Storage();
    const date = new Date().toISOString().slice(0, 10);
    const path = `firebase-auth/${date}.json`;
    const payload = JSON.stringify({
      exported_at: new Date().toISOString(),
      user_count: users.length,
      users,
    }, null, 2);
    await storage.bucket(backups).file(path).save(payload, {
      contentType: "application/json",
      metadata: { cacheControl: "no-store" },
    });
    // Separate recovery boundary: the runtime can append but cannot read,
    // overwrite, list or delete snapshots. Existing mutable backups remain
    // available for per-user erasure. Retention/lifecycle: seven days.
    await storage.bucket(vault).file(`firebase-auth/${date}/${crypto.randomUUID()}.json`).save(payload, {
      contentType: "application/json", preconditionOpts: { ifGenerationMatch: 0 },
      metadata: { cacheControl: "private, no-store" },
    });

    // Credentials never enter the mutable 365-day identity export. This separate
    // seven-day recovery record includes the matching native SCRYPT config.
    const name = `auth-recovery/${date}/${crypto.randomUUID()}.json`;
    stage = "export-credentials";
    const snapshot = await collectAuthRecovery();
    stage = "encrypt-credentials";
    const recovery = await encryptAuthRecovery(snapshot, name);
    stage = "write-encrypted-snapshot";
    await storage.bucket(vault).file(name).save(JSON.stringify(recovery), {
      contentType: "application/json", preconditionOpts: { ifGenerationMatch: 0 },
      metadata: { cacheControl: "private, no-store" },
    });

    // Audit: mass export of the Firebase Auth user list. Runs daily per Scheduler config;
    // any unscheduled invocation here is suspicious and should be reviewed.
    console.log("AUDIT backup-users complete", JSON.stringify({ user_count: users.length, path }));
    await apiAudit?.log({
      source: "api",
      functionName: "audit-backup-users",
      level: "warn",
      message: `backup-users exported ${users.length} Firebase users to gs://${backups}/${path}`,
      details: { user_count: users.length, path, request_ip: apiAudit.requestIp },
    });

    return { user_count: users.length, path: `gs://${backups}/${path}` };
  } catch {
    // Never propagate SDK/Gaxios exceptions containing credentials or records.
    console.error("backup-users failed", { stage });
    await apiAudit?.log({ functionName: "backup-users", message: "Backup failed", details: { stage } });
    throw new Error("Backup failed");
  }
}
