import { describe, expect, it } from "vitest";
import { deletionAuditId, findUnhandledUserTables, scrubFirebaseBackup, USER_TABLE_DELETE_ORDER, userIdDeletionPredicate } from "../userDeletion.js";

describe("account deletion coverage", () => {
  it("fails closed for new user-owned tables", () => {
    expect(findUnhandledUserTables(["profiles", "articles", "new_private_data"]))
      .toEqual(["new_private_data"]);
  });

  it("covers current and historical user tables without duplicates", () => {
    expect(findUnhandledUserTables([...USER_TABLE_DELETE_ORDER])).toEqual([]);
    expect(new Set(USER_TABLE_DELETE_ORDER).size).toBe(USER_TABLE_DELETE_ORDER.length);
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
