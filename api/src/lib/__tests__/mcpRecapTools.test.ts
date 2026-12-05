import { describe, expect, it } from "vitest";
import { executeMcpTool, listMcpTools, toolWritePermission } from "../mcpTools.js";

const read = new Set(["settings:read"]);
const write = new Set(["settings"]);
const none = new Set<string>();
const reads = ["list_recap_module_types", "list_recap_editions", "get_recap_edition", "list_recap_modules",
  "get_recap_module", "preview_recap_edition", "list_recap_revisions"];
const writes = ["create_recap_edition", "update_recap_edition", "delete_recap_edition", "create_recap_module",
  "update_recap_module", "reorder_recap_modules", "set_recap_module_enabled", "delete_recap_module",
  "bind_recap_module_inputs", "set_recap_module_prompt", "set_recap_module_image_selector", "rollback_recap_revision"];

describe("recap tool grants", () => {
  it.each([...reads, ...writes])("%s and its Settings alias share the schema and enforce their grant on direct calls", async name => {
    const alias = name.replace(/^(\w+)_recap_(.+)$/, "recap_$1_$2");
    const isRead = reads.includes(name);
    const visible = isRead ? listMcpTools(read) : listMcpTools(none, write);
    const unrelated = listMcpTools(new Set(["recaps:read"]), new Set(["ai_actions"]));
    const original = visible.find(t => t.name === name);
    expect(original).toBeDefined();
    expect(visible.find(t => t.name === alias)?.inputSchema).toEqual(original.inputSchema);
    for (const spelling of [name, alias]) {
      expect(toolWritePermission(spelling)).toBe(isRead ? null : "settings");
      expect(unrelated.some(t => t.name === spelling)).toBe(false);
      await expect(executeMcpTool("fixture", isRead ? none : read, spelling, {}, isRead ? write : none))
        .rejects.toThrow(isRead ? "Missing OAuth scope: settings:read" : "Missing write permission: settings");
    }
  });

  it("requires a verified client for mutations and rejects identity in tool arguments", async () => {
    const input = { key: "sample", label: "Sample" };
    await expect(executeMcpTool("fixture", none, "create_recap_edition", input, write)).rejects.toMatchObject({ code: "validation" });
    for (const key of ["user_id", "client_id", "actor"]) {
      await expect(executeMcpTool("fixture", none, "create_recap_edition", { ...input, [key]: "other" }, write, undefined, undefined, "fixture-client"))
        .rejects.toMatchObject({ code: "validation" });
    }
  });
});
