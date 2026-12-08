import { beforeEach, describe, expect, it, vi } from "vitest";
import * as db from "../db.js";
import { executeMcpTool, listMcpTools, toolWritePermission } from "../mcpTools.js";
import * as recapCandidates from "../recapCandidates.js";
import * as recapDeduplication from "../recapDeduplication.js";
import * as recapPool from "../../recapModules/pool.js";
import { previewEdition } from "../../recapModules/preview.js";
import { RecapStore } from "../../recapModules/store.js";

const read = new Set(["settings:read"]);
const previewRead = new Set(["settings:read", "articles:read"]);
const write = new Set(["settings"]);
const none = new Set<string>();
const configReads = ["list_recap_module_types", "list_recap_editions", "get_recap_edition", "list_recap_modules",
  "get_recap_module", "list_recap_revisions"];
const writes = ["create_recap_edition", "update_recap_edition", "delete_recap_edition", "create_recap_module",
  "update_recap_module", "reorder_recap_modules", "set_recap_module_enabled", "delete_recap_module",
  "bind_recap_module_inputs", "set_recap_module_prompt", "set_recap_module_image_selector", "rollback_recap_revision"];

describe("recap tool grants", () => {
  beforeEach(() => vi.restoreAllMocks());

  it.each([...configReads, ...writes])("%s and its Settings alias share the schema and enforce their grant on direct calls", async name => {
    const alias = name.replace(/^(\w+)_recap_(.+)$/, "recap_$1_$2");
    const isRead = configReads.includes(name);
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

  it("requires both settings:read and articles:read for preview_recap_edition discovery and execution", async () => {
    const both = listMcpTools(previewRead);
    const settingsOnly = listMcpTools(read);
    const articlesOnly = listMcpTools(new Set(["articles:read"]));
    const original = both.find(t => t.name === "preview_recap_edition");
    expect(original).toBeDefined();
    expect(both.find(t => t.name === "recap_preview_edition")?.inputSchema).toEqual(original!.inputSchema);

    for (const spelling of ["preview_recap_edition", "recap_preview_edition"]) {
      expect(toolWritePermission(spelling)).toBeNull();
      expect(settingsOnly.some(t => t.name === spelling)).toBe(false);
      expect(articlesOnly.some(t => t.name === spelling)).toBe(false);
      await expect(executeMcpTool("fixture", read, spelling, {}, write))
        .rejects.toThrow("Missing OAuth scope: articles:read");
      await expect(executeMcpTool("fixture", new Set(["articles:read"]), spelling, {}, write))
        .rejects.toThrow("Missing OAuth scope: settings:read");
    }
  });

  it("marks delete_recap_edition and delete_recap_module with destructiveHint while keeping restorable settings access", () => {
    const visible = listMcpTools(none, write);
    for (const spelling of ["delete_recap_edition", "recap_delete_edition", "delete_recap_module", "recap_delete_module"]) {
      const tool = visible.find(t => t.name === spelling);
      expect(tool?.annotations.destructiveHint, spelling).toBe(true);
      expect(tool?.inputSchema.properties, spelling).not.toHaveProperty("confirm");
    }
    expect(visible.find(t => t.name === "update_recap_edition")?.annotations.destructiveHint).toBe(false);
  });

  it("redacts URL-bearing feed titles and omits prior-recap deduplication without recaps:read", async () => {
    const dbQuery = vi.fn().mockResolvedValue({ rows: [{ recap_output_language: "en" }] });
    vi.spyOn(db, "getPool").mockReturnValue({ query: dbQuery } as never);
    vi.spyOn(RecapStore.prototype, "ownedInputs").mockResolvedValue(undefined);
    const secretUrl = "https://private.example/rss?token=secret-token";
    vi.spyOn(recapCandidates, "fetchRecapCandidates").mockResolvedValue([{
      id: "00000000-0000-4000-8000-000000000010",
      feed_id: "00000000-0000-4000-8000-000000000020",
      title: "Synthetic Headline",
      url: "https://example.com/story",
      feed_title: secretUrl,
      feed_url: secretUrl,
      feed_type: "rss",
      include_in_recaps: true,
      recap_signal_only: false,
      published_at: new Date("2026-12-08T10:00:00Z"),
      saved_at: new Date("2026-12-08T10:00:00Z"),
    }]);
    vi.spyOn(recapPool, "extraCandidates").mockResolvedValue([]);
    const dedupSpy = vi.spyOn(recapDeduplication, "loadRecapDeduplication").mockResolvedValue({
      system: "DEDUP RULE",
      context: "\n\nPREVIOUS RECAPS: private-prior-recap-body",
      metadata: { enabled: true, history_hours: 72, compared_recaps: [] },
    });

    const draft = {
      edition: { key: "morning", label: "Morning", deduplicate: true },
      modules: [
        {
          key: "custom_render",
          title: "Custom",
          kind: "custom" as const,
          renderer: "list" as const,
          custom_ref: { declarative: { template: "{{#each items}}{{title}}|{{feed_title}}|{{source}}\n{{/each}}" } },
        },
        {
          key: "oracle_probe",
          title: "Oracle",
          kind: "prose" as const,
          renderer: "prose_block" as const,
          inputs: {
            sources: {},
            claim: "shared" as const,
            filter: { field: "feed_title", op: "contains" as const, value: "secret-token" },
          },
        },
      ],
    };

    const withoutRecaps = await executeMcpTool("fixture", previewRead, "preview_recap_edition", { draft }, none) as Awaited<ReturnType<typeof previewEdition>>;
    expect(dedupSpy).not.toHaveBeenCalled();
    expect(withoutRecaps.user_message_preview).not.toContain("private-prior-recap-body");
    expect(withoutRecaps.notes).toContain("Prior recap deduplication omitted because recaps:read scope was not granted.");
    expect(withoutRecaps.rendered_blocks[0].text).toBe("Synthetic Headline|Source|Source\n");
    expect(JSON.stringify(withoutRecaps)).not.toContain("secret-token");
    expect(withoutRecaps.modules.find(m => m.key === "oracle_probe")?.matched_count).toBe(0);

    const withRecaps = await executeMcpTool("fixture", new Set([...previewRead, "recaps:read"]), "preview_recap_edition", { draft }, none) as Awaited<ReturnType<typeof previewEdition>>;
    expect(dedupSpy).toHaveBeenCalledTimes(1);
    expect(withRecaps.user_message_preview).toContain("private-prior-recap-body");
    expect(withRecaps.rendered_blocks[0].text).toBe("Synthetic Headline|Source|Source\n");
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
