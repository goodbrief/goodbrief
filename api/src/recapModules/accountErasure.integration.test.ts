import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { useSchemaDatabase } from "../adapterEngine/testing/__tests__/preAdapterDatabase.js";
import { getPool } from "../lib/db.js";
import { deleteUserAccount } from "../lib/userDeletion.js";
import { createEdition, createModule, getDictionary, getModule, listEditions, listRevisions, updateDictionary } from "./service.js";

vi.mock("../lib/firebase.js", () => ({ getAuth: () => ({ deleteUser: vi.fn() }) }));
vi.mock("@google-cloud/storage", () => ({
  Storage: class { bucket() { return { getFiles: async () => [[]] }; } },
}));

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("recap account erasure with runtime grants", () => {
  const fixture = useSchemaDatabase("current");
  let pool: Pool;

  beforeAll(() => {
    vi.stubEnv("DATABASE_URL", fixture().runtimeUrl);
    pool = getPool();
  });
  afterAll(async () => {
    await pool?.end();
    vi.unstubAllEnvs();
  });

  async function seed(owner: string) {
    await pool.query("INSERT INTO profiles(user_id) VALUES ($1)", [owner]);
    const edition = await createEdition(owner, { key: "sample", label: "Sample" }, "ui");
    const module = await createModule(owner, edition.id, {
      key: "summary", title: "Summary", kind: "prose", renderer: "prose_block",
    }, "ui");
    const dict = await getDictionary(owner);
    await updateDictionary(
      owner,
      { expected_version: dict.version, entries: [...dict.entries, { token: "Lab7", spoken: "Lab seven", category: "term" }] },
      "ui",
    );
    return { edition, module, history: await listRevisions(owner) };
  }

  it("deletes the owner's modules, editions, pronunciations and history while preserving global and other owners' rows", async () => {
    const erased = "fixture-erased", kept = "fixture-kept";
    const target = await seed(erased);
    const erasedEditions = await listEditions(erased);
    const erasedModules = target.history.revisions.filter(r => r.action === "create_module");
    const other = await seed(kept);

    const result = await deleteUserAccount(erased);
    expect(result.database).toMatchObject({
      recap_pronunciations: 1,
      recap_modules: erasedModules.length,
      recap_editions: erasedEditions.length,
      recap_module_revisions: target.history.revisions.length,
    });
    const globalCount = (await pool.query("SELECT count(*)::int AS n FROM recap_pronunciations WHERE user_id IS NULL")).rows[0].n;
    expect(globalCount).toBeGreaterThan(0);
    expect((await getDictionary(kept)).entries.some((entry) => entry.token === "Lab7")).toBe(true);
    await expect(listEditions(erased)).rejects.toMatchObject({code: "not_found"});
    await expect(getModule(erased, target.module.id)).rejects.toMatchObject({ code: "not_found" });
    expect((await listRevisions(erased)).revisions).toEqual([]);
    expect(await listEditions(kept)).toContainEqual(other.edition);
    expect(await getModule(kept, other.module.id)).toEqual(other.module);
    expect(await listRevisions(kept)).toEqual(other.history);
  });
});
