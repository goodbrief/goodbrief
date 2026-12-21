import { beforeEach, describe, expect, it, vi } from "vitest";
import { LLMRateLimitError } from "../llm.js";

const state = vi.hoisted(() => ({
  queries: [] as Array<{ sql: string; params: unknown[] }>,
  llm: vi.fn(),
  logError: vi.fn().mockResolvedValue(undefined),
  reportFailure: vi.fn().mockResolvedValue(undefined),
  resolveFailure: vi.fn().mockResolvedValue(undefined),
  dispatchRun: vi.fn().mockResolvedValue(undefined),
  runRow: null as Record<string, unknown> | null,
  storyRow: null as Record<string, unknown> | null,
  retryAt: new Date("2026-12-21T16:00:00Z") as Date | null,
}));

function makeClient() {
  return {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      state.queries.push({ sql, params });
      if (/SELECT story_id FROM story_runs/i.test(sql)) return { rows: [{ story_id: state.storyRow?.id }], rowCount: 1 };
      if (/SELECT \* FROM stories/i.test(sql)) return { rows: [state.storyRow], rowCount: 1 };
      if (/SELECT id FROM story_runs WHERE story_id/i.test(sql)) return { rows: [], rowCount: 0 };
      if (/UPDATE story_runs SET status='running'/i.test(sql)) return { rows: [state.runRow], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    }),
    release: vi.fn(),
  };
}

vi.mock("../db.js", () => ({
  getPool: () => ({ connect: vi.fn(async () => makeClient()) }),
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    state.queries.push({ sql, params });
    if (/UPDATE story_runs SET status='error'/i.test(sql)) {
      const retryable = Boolean(params[7]);
      const attempt = Number(state.runRow?.attempt || 1);
      const trigger = String(state.runRow?.trigger || "scheduled");
      const retry_at = trigger === "scheduled" && attempt < 3 && retryable ? state.retryAt : null;
      return { rows: [{ retry_at }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  }),
  queryOne: vi.fn(async () => null),
}));
vi.mock("../boundedReadDb.js", () => ({
  queryRows: vi.fn(async (sql: string) => {
    if (/FROM story_runs/i.test(sql)) return [];
    return [];
  }),
  ReadBudgetError: class ReadBudgetError extends Error {
    kind = "timeout";
  },
}));
vi.mock("../llm.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../llm.js")>()),
  callLLM: state.llm,
}));
vi.mock("../gemini.js", () => ({ getUserPrefs: vi.fn(async () => ({})) }));
vi.mock("../aiModels.js", () => ({ getModelPreference: () => "gemini-test" }));
vi.mock("../sourceHealth.js", () => ({ automaticWorkAllowed: async () => true }));
vi.mock("../errorLogger.js", () => ({ logError: state.logError }));
vi.mock("../processingFailures.js", () => ({
  reportProcessingFailure: state.reportFailure,
  resolveProcessingFailure: state.resolveFailure,
  processingFailureReason: () => "Provider quota reached",
}));
vi.mock("../storyMetrics.js", () => ({ syncStoryMetrics: vi.fn() }));
vi.mock("../storyDispatch.js", () => ({ dispatchStoryRun: state.dispatchRun }));

import { executeStoryRun } from "../storyResearch.js";
import { safeDiagnostics } from "../processingDiagnostics.js";
import { libraryResources } from "../mcpLibraryResources.js";

const STORY_ID = "00000000-0000-4000-8000-000000000051";
const RUN_ID = "00000000-0000-4000-8000-000000000052";

describe("executeStoryRun 429 classification and operator diagnostics", () => {
  beforeEach(() => {
    state.queries = [];
    state.llm.mockReset();
    state.logError.mockClear();
    state.reportFailure.mockClear();
    state.resolveFailure.mockClear();
    state.dispatchRun.mockClear();
    state.storyRow = {
      id: STORY_ID,
      user_id: "alice",
      name: "Test Story",
      description: "Monitor official updates",
      config_version: 1,
      archived: false,
      auto_enrich_schedule: JSON.stringify({ frequency: "daily" }),
      story_type: "narrative",
      metric_config: null,
      research_config: { sources: "library" },
      research_state: {},
      summary: "",
    };
    state.runRow = {
      id: RUN_ID,
      story_id: STORY_ID,
      attempt: 1,
      trigger: "scheduled",
      created_at: new Date(),
      config_version: 1,
      error_code: null,
      result: { mode: "all" },
      checkpoint: {
        plan_version: 2,
        plan: { subjects: ["Acme"], queries: ["Acme"], question: "Any update?" },
        evidence: [
          { id: "L1", title: "Official Filing", url: "https://official.example/report", text: "Official filing body" },
        ],
      },
    };
  });

  it("classifies Gemini HTTP 429 with billing text as quota and keeps scheduled retries bounded", async () => {
    state.llm.mockRejectedValue(
      new LLMRateLimitError(
        "gemini",
        "You exceeded your current quota, please check your plan and billing details and spend cap.",
        { userId: "alice", keySource: "custom", keyId: "own-gemini-grounding", model: "gemini-2.5-pro", feature: "story-research" },
      ),
    );

    await executeStoryRun("alice", RUN_ID);

    const errorUpdate = state.queries.find((q) => /UPDATE story_runs SET status='error'/i.test(q.sql));
    expect(errorUpdate).toBeTruthy();
    expect(errorUpdate!.params[2]).toBe("provider_429");
    expect(errorUpdate!.params[7]).toBe(true); // retryable
    expect(errorUpdate!.params[12]).toBeNull(); // no operator_diagnostics for non-validation failure

    const healthCall = state.queries.find((q) => /source_health_record.*source_health_reason/i.test(q.sql));
    expect(healthCall).toBeTruthy();
    const reasonInput = String(healthCall!.params[3]);
    expect(reasonInput).toMatch(/429|quota/i);
    expect(reasonInput).not.toMatch(/billing|401|402|spend.?cap|key/i);
    expect(state.dispatchRun).toHaveBeenCalledWith(RUN_ID, 1, state.retryAt);
  });

  it("stores bounded sanitized operator_diagnostics on final validation failure without exposing it to users", async () => {
    const badDraft = JSON.stringify({
      title: "Update",
      report: "See [Unmatched](https://user:secret@unverified.example/path?token=SECRET_TOKEN#frag) and [Bad](javascript:alert(1)).",
      understanding: "Summary with [Unmatched](https://other.example/x?api_key=SECRET2).",
      material: true,
      complete: true,
      reason: "Update",
      evidence_ids: ["L1"],
      milestone_ids: [],
    });
    state.llm.mockResolvedValue({ text: badDraft });

    await executeStoryRun("alice", RUN_ID);

    // One initial report call + one repair call
    expect(state.llm).toHaveBeenCalledTimes(2);

    const errorUpdate = state.queries.find((q) => /UPDATE story_runs SET status='error'/i.test(q.sql));
    expect(errorUpdate).toBeTruthy();
    expect(errorUpdate!.params[2]).toBe("missing_citation");

    const userDiagnostics = JSON.parse(String(errorUpdate!.params[10]));
    expect(userDiagnostics).not.toHaveProperty("operator_diagnostics");
    expect(userDiagnostics).not.toHaveProperty("offending_links");
    expect(userDiagnostics).not.toHaveProperty("draft_snippet");

    const opDiag = JSON.parse(String(errorUpdate!.params[12]));
    expect(opDiag.offending_links).toEqual([
      "https://unverified.example/path",
      "javascript:alert(1)",
      "https://other.example/x",
    ]);
    expect(opDiag.citation_normalization).toMatchObject({ dropped_unmatched: 2, dropped_unsafe_scheme: 1 });
    expect(JSON.stringify(opDiag)).not.toContain("SECRET");
    expect(JSON.stringify(opDiag)).not.toContain("user:secret");
    expect(JSON.stringify(opDiag)).not.toContain("token=");

    // Operator log receives operator_diagnostics; safeDiagnostics strips any extra fields
    expect(state.logError).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ operator_diagnostics: opDiag }),
      }),
    );
    const projected = safeDiagnostics({ ...userDiagnostics, operator_diagnostics: opDiag } as Record<string, unknown>);
    expect(projected).not.toHaveProperty("operator_diagnostics");
    expect(projected).not.toHaveProperty("offending_links");

    // MCP story_run resource strips operator_diagnostics from r.result
    const storyRunResource = libraryResources.find((r) => r.kind === "story_run");
    expect(storyRunResource?.fields).toContain("r.result - 'operator_diagnostics' AS result");
  });
});
