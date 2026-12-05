import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CASCADE_DELETED_USER_TABLES, deletionAuditId, findUnhandledUserTables, scrubFirebaseBackup, USER_TABLE_DELETE_ORDER, userIdDeletionPredicate } from "../userDeletion.js";

describe("account deletion coverage", () => {
  it("fails closed for new user-owned tables", () => {
    expect(findUnhandledUserTables(["profiles", "articles", "new_private_data"]))
      .toEqual(["new_private_data"]);
  });

  it("covers current and historical user tables without duplicates", () => {
    const handled = [...USER_TABLE_DELETE_ORDER, ...CASCADE_DELETED_USER_TABLES];
    expect(findUnhandledUserTables(handled)).toEqual([]);
    expect(new Set(handled).size).toBe(handled.length);
  });

  it("covers every baseline user_id column", () => {
    const schema = readFileSync(new URL("../../../../tools/dev/schema.sql", import.meta.url), "utf8")
      .replace(/--[^\n]*/g, "");
    const owned = new Set<string>();
    for (const [, table, columns] of schema.matchAll(
      /\bCREATE\s+TABLE\s+(?:IF NOT EXISTS\s+)?(?:public\.)?"?(\w+)"?\s*\(([^;]+);/gi,
    )) {
      if (/(?:^|,)\s*"?user_id"?\s+\w/i.test(columns)) owned.add(table);
    }
    for (const [, table] of schema.matchAll(
      /\bALTER\s+TABLE\s+(?:ONLY\s+)?(?:public\.)?"?(\w+)"?\s+[^;]*?\bADD\s+(?:COLUMN\s+)?(?:IF NOT EXISTS\s+)?"?user_id"?\s+\w/gi,
    )) owned.add(table);

    expect(findUnhandledUserTables([...owned])).toEqual([]);
    // Optional or historical tables (a downstream layer may add one to the schema)
    // still need erasure on installations that have them.
    const optional = new Set(["dataset_articles", "datasets", "real_estate_listings"]);
    expect(USER_TABLE_DELETE_ORDER.filter(table => !owned.has(table) && !optional.has(table))).toEqual([]);
    expect(CASCADE_DELETED_USER_TABLES.filter(table => !owned.has(table))).toEqual([]);
  });

  it("deletes children before their parents and finishes with profiles", () => {
    const before = (child: typeof USER_TABLE_DELETE_ORDER[number], parent: typeof USER_TABLE_DELETE_ORDER[number]) =>
      expect(USER_TABLE_DELETE_ORDER.indexOf(child)).toBeLessThan(USER_TABLE_DELETE_ORDER.indexOf(parent));
    before("adapter_record_values", "adapter_record_observations");
    before("adapter_record_observations", "adapter_records");
    before("adapter_records", "articles");
    before("adapter_records", "feed_adapter_bindings");
    before("adapter_runs", "feed_adapter_bindings");
    before("feed_adapter_bindings", "feeds");
    for (const child of ["feed_adapter_bindings", "adapter_audit_events", "adapter_confirmation_receipts", "adapter_model_reservations"] as const)
      before(child, "adapter_definitions");
    expect(USER_TABLE_DELETE_ORDER.at(-1)).toBe("profiles");
    expect(USER_TABLE_DELETE_ORDER.indexOf("article_attachments")).toBeLessThan(USER_TABLE_DELETE_ORDER.indexOf("articles"));
    expect(USER_TABLE_DELETE_ORDER.indexOf("article_attachment_cleanup")).toBeGreaterThan(USER_TABLE_DELETE_ORDER.indexOf("articles"));
  });

  it("uses a stable non-reversible audit identifier", () => {
    const id = deletionAuditId("firebase-user-id");
    expect(id).toMatch(/^[a-f0-9]{16}$/);
    expect(id).toBe(deletionAuditId("firebase-user-id"));
    expect(id).not.toContain("firebase-user-id");
  });

  it("removes only the deleted UID from an auth backup", () => {
    const original = { user_count: 2, exported_at: "then", users: [{ uid: "keep" }, { uid: "delete" }] };
    const scrubbed = scrubFirebaseBackup(original, "delete");
    expect(scrubbed.removed).toBe(1);
    expect(scrubbed.payload).toEqual({ user_count: 1, exported_at: "then", users: [{ uid: "keep" }] });
    expect(original.user_count).toBe(2);
  });

  it("does not cast Firebase-native IDs into legacy UUID columns", () => {
    expect(userIdDeletionPredicate("text", "firebase-native-id")).toBe("user_id = $1");
    expect(userIdDeletionPredicate("uuid", "firebase-native-id")).toBeNull();
    expect(userIdDeletionPredicate("uuid", "00000000-0000-4000-8000-000000000000"))
      .toBe("user_id = $1::uuid");
  });
});
