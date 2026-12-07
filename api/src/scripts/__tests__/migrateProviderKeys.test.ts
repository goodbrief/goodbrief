import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { main, parseMigrationMode, runProviderKeyMigration } from "../migrateProviderKeys.js";

describe("migrateProviderKeys CLI", () => {
  it("requires PROVIDER_KEY_MIGRATION_MODE to be exactly verify or apply", () => {
    expect(parseMigrationMode("verify")).toBe("verify");
    expect(parseMigrationMode("apply")).toBe("apply");
    for (const invalid of [undefined, "", "VERIFY", "dry-run", "verify ", "apply\n"]) {
      expect(() => parseMigrationMode(invalid)).toThrow("Explicit migration mode required");
    }
  });

  it("prints JSON counts, clears cache, ends pool, and sets exit code 1 when verify sees legacy keys", async () => {
    const end = vi.fn(async () => {});
    const pool = { end } as unknown as Pool;
    const clearCache = vi.fn();
    const migrate = vi.fn(async (_p: Pool, apply: boolean) => ({
      profiles: 2,
      encrypted: apply ? 3 : 1,
      legacy: apply ? 0 : 2,
    }));
    const out: string[] = [];
    const err: string[] = [];

    const verifyFail = await main("verify", {
      getDb: () => pool,
      migrate,
      clearCache,
      log: line => out.push(line),
      logError: line => err.push(line),
    });
    expect(verifyFail).toBe(1);
    expect(migrate).toHaveBeenCalledWith(pool, false);
    expect(JSON.parse(out[0])).toEqual({ mode: "verify", profiles: 2, encrypted: 1, legacy: 2 });
    expect(err).toEqual([]);
    expect(clearCache).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);

    const applyOk = await main("apply", {
      getDb: () => pool,
      migrate,
      clearCache,
      log: line => out.push(line),
      logError: line => err.push(line),
    });
    expect(applyOk).toBe(0);
    expect(migrate).toHaveBeenLastCalledWith(pool, true);
    expect(JSON.parse(out[1])).toEqual({ mode: "apply", profiles: 2, encrypted: 3, legacy: 0 });
    expect(clearCache).toHaveBeenCalledTimes(2);
    expect(end).toHaveBeenCalledTimes(2);

    migrate.mockResolvedValueOnce({ profiles: 2, encrypted: 3, legacy: 0 });
    const verifyOk = await main("verify", {
      getDb: () => pool,
      migrate,
      clearCache,
      log: line => out.push(line),
      logError: line => err.push(line),
    });
    expect(verifyOk).toBe(0);
    expect(JSON.parse(out[2])).toEqual({ mode: "verify", profiles: 2, encrypted: 3, legacy: 0 });
  });

  it("logs only a generic error and cleans up when migration throws", async () => {
    const end = vi.fn(async () => {});
    const pool = { end } as unknown as Pool;
    const clearCache = vi.fn();
    const migrate = vi.fn(async () => {
      throw new Error("raw-secret-token-should-never-appear");
    });
    const out: string[] = [];
    const err: string[] = [];

    const code = await main("apply", {
      getDb: () => pool,
      migrate,
      clearCache,
      log: line => out.push(line),
      logError: line => err.push(line),
    });
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(err).toHaveLength(1);
    expect(err[0]).not.toContain("raw-secret-token");
    expect(clearCache).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid mode without opening a pool while still clearing cache", async () => {
    const getDb = vi.fn();
    const clearCache = vi.fn();
    await expect(runProviderKeyMigration("invalid", getDb, undefined, clearCache)).rejects.toThrow("Explicit migration mode required");
    expect(getDb).not.toHaveBeenCalled();
    expect(clearCache).toHaveBeenCalledTimes(1);
  });
});
