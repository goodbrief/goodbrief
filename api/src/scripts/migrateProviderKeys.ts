import { pathToFileURL } from "node:url";
import type { Pool } from "pg";
import { getPool } from "../lib/db.js";
import { clearProviderKeyCache } from "../lib/providerKeyEncryption.js";
import { migrateProviderKeys } from "../lib/providerKeyMigration.js";

export type ProviderKeyMigrationMode = "verify" | "apply";

export function parseMigrationMode(raw: string | undefined): ProviderKeyMigrationMode {
  if (raw !== "verify" && raw !== "apply") {
    throw new Error("Explicit migration mode required");
  }
  return raw;
}

export async function runProviderKeyMigration(
  rawMode: string | undefined,
  getDb: () => Pool = getPool,
  migrate: typeof migrateProviderKeys = migrateProviderKeys,
  clearCache: () => void = clearProviderKeyCache,
): Promise<{ mode: ProviderKeyMigrationMode; profiles: number; encrypted: number; legacy: number }> {
  let pool: Pool | undefined;
  try {
    const mode = parseMigrationMode(rawMode);
    pool = getDb();
    const result = await migrate(pool, mode === "apply");
    return { mode, ...result };
  } finally {
    clearCache();
    await pool?.end();
  }
}

export async function main(
  rawMode: string | undefined = process.env.PROVIDER_KEY_MIGRATION_MODE,
  deps?: {
    getDb?: () => Pool;
    migrate?: typeof migrateProviderKeys;
    clearCache?: () => void;
    log?: (line: string) => void;
    logError?: (line: string) => void;
  },
): Promise<number> {
  const log = deps?.log ?? console.info;
  const logError = deps?.logError ?? console.error;
  try {
    const summary = await runProviderKeyMigration(rawMode, deps?.getDb, deps?.migrate, deps?.clearCache);
    log(JSON.stringify(summary));
    if (summary.mode === "verify" && summary.legacy !== 0) {
      return 1;
    }
    return 0;
  } catch {
    logError("Provider key migration failed. Set PROVIDER_KEY_MIGRATION_MODE to verify or apply and check database and KMS access.");
    return 1;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = await main();
}
