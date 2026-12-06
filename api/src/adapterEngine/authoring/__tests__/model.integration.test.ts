import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../../test/baselineDatabase.js";
import { LLMKeyRequiredError } from "../../../lib/llmCredentials.js";
import { callLLM } from "../../../lib/llm.js";
import { modelDigest, runRecorded } from "../../testing/replay.js";
import { transaction } from "../../persistence.js";
import { digestParts } from "../../budget.js";
import { modelProposal, modelRequest } from "../model.js";
import { dailyTokens, reserveModel, settleModel } from "../modelBudget.js";
import { getResult, testProposal } from "../proposals.js";
import { samples, definition } from "./fixtures.js";

let db: Pool;
vi.mock("../../../lib/db.js", () => ({ getPool: () => db }));
vi.mock("../../../lib/llm.js", async orig => ({ ...await orig<object>(), callLLM: vi.fn() }));

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("model proposals and prepaid daily budget", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, pool => { db = pool; });
  let owner: string;
  const request = modelRequest(samples);
  const digest = modelDigest(request);
  const input = { samples, baseRevision: 0 };
  beforeEach(async () => {
    vi.mocked(callLLM).mockReset();
    owner = randomUUID();
    await db.query("INSERT INTO profiles(user_id,approved) VALUES ($1,true)", [owner]);
  });


  it("replays the saved-search model answer through the production schema prompt and validates it before storage", async () => {
    const replay = await runRecorded({ models: { [digest]: definition } }, async ({ model }) => {
      vi.mocked(callLLM).mockImplementationOnce(async req => {
        expect(req).toMatchObject({ userId: owner, credentialPolicy: "user-only", maxRetries: 0, allowQuotaFallback: false });
        const schemaStart = req.system.indexOf("{");
        const value = await model({ schema: JSON.parse(req.system.slice(schemaStart)), input: JSON.parse(req.messages[0].content) });
        return { text: JSON.stringify(value), tokenCost: 800 };
      });
      return modelProposal(owner, input);
    });
    expect(replay.transcript).toEqual([{ kind: "model", digest }]);
    expect((await testProposal(owner, { proposalId: replay.result.proposalId })).result.passed).toBe(true);
    expect((await getResult(owner, { proposalId: replay.result.proposalId })).candidate).toEqual(definition);
    const result = await db.query("SELECT charged FROM adapter_model_budgets WHERE user_id=$1", [owner]);
    expect(result.rows).toEqual([{ charged: 800 }]);
    const events = await db.query("SELECT action,digest FROM adapter_audit_events WHERE user_id=$1", [owner]);
    expect(events.rows).toEqual(expect.arrayContaining([
      { action: "model_reserved", digest: null }, { action: "model_charged", digest: null }]));
    expect(JSON.stringify(events.rows)).not.toContain(samples.positive[0].subject);
  });

  it("requires a listing view from a model asked to design classifieds", async () => {
    const { view, ...withoutView } = definition;
    expect(view.listing).toBeDefined();
    await expect(modelProposal(owner, { ...input, view: "listing" }, async (_, request) => {
      expect(request.schema).toMatchObject({ required: expect.arrayContaining(["view"]) });
      return { value: withoutView, tokens: 700 };
    })).rejects.toMatchObject({ status: 422 });
  });

  it.each(["unexpected", "unmetered"])("discards a %s answer with fail-closed accounting", async mode => {
    const value = mode === "unexpected" ? { ...definition, script: "extra member" } : definition;
    const replay = runRecorded({ models: { [digest]: value } }, async ({ model }) =>
      modelProposal(owner, input, async (_, req) => ({ value: await model(req), tokens: mode === "unmetered" ? null : 700 })));
    await expect(replay).rejects.toMatchObject({ status: mode === "unmetered" ? 502 : 422 });
    expect((await db.query("SELECT id FROM adapter_proposals WHERE user_id=$1", [owner])).rowCount).toBe(0);
    const { rows: [b] } = await db.query("SELECT charged FROM adapter_model_budgets WHERE user_id=$1", [owner]);
    if (mode === "unmetered") expect(b.charged).toBeGreaterThan(8192);
    else expect(b.charged).toBe(700);
  });

  it("releases a preflight failure, enforces per-owner request rate and never generates on denial", async () => {
    vi.mocked(callLLM).mockRejectedValue(new LLMKeyRequiredError("Missing owner credential"));
    await expect(modelProposal(owner, input)).rejects.toMatchObject({ status: 422 });
    await db.query("UPDATE adapter_rate_limits SET window_start=now()+interval '1 minute' WHERE scope_key=$1",
      [digestParts("authoring", "model", owner)]);
    for (let i = 1; i < 4; ++i) await expect(modelProposal(owner, input)).rejects.toMatchObject({ status: 422 });
    await expect(modelProposal(owner, input)).rejects.toMatchObject({ status: 429 });
    expect(callLLM).toHaveBeenCalledTimes(4);
    expect((await db.query("SELECT charged FROM adapter_model_budgets WHERE user_id=$1", [owner])).rows).toEqual([{ charged: 0 }]);
    expect((await db.query("SELECT id FROM adapter_model_reservations WHERE user_id=$1", [owner])).rowCount).toBe(0);
    expect((await db.query("SELECT status,current_version_id FROM adapter_definitions WHERE user_id=$1", [owner])).rows)
      .toEqual([{ status: "archived", current_version_id: null }]);
  });

  it("requires an owned definition at the requested base before reserving or generating", async () => {
    const { rows: [d] } = await db.query("INSERT INTO adapter_definitions(user_id,name,kind) VALUES ($1,'Draft','newsletter') RETURNING id", [owner]);
    const other = randomUUID();
    await db.query("INSERT INTO profiles(user_id,approved) VALUES ($1,true)", [other]);
    await expect(modelProposal(other, { ...input, definitionId: d.id })).rejects.toMatchObject({ status: 404 });
    await expect(modelProposal(owner, { ...input, definitionId: d.id, baseRevision: 1 })).rejects.toMatchObject({ status: 409 });
    expect((await db.query("SELECT user_id FROM adapter_model_budgets WHERE user_id=ANY($1)", [[owner, other]])).rowCount).toBe(0);
    expect(callLLM).not.toHaveBeenCalled();
  });

  it("atomically reserves the daily cap and fences cross-owner and repeated settlements", async () => {
    const { rows: [d] } = await db.query("INSERT INTO adapter_definitions(user_id,name,kind) VALUES ($1,'Draft','newsletter') RETURNING id", [owner]);
    const reserve = (units: number) => transaction(c => reserveModel(c, owner, d.id, units));
    const pair = await Promise.allSettled([reserve(dailyTokens), reserve(dailyTokens)]);
    const wins = pair.filter(p => p.status === "fulfilled");
    expect(wins).toHaveLength(1);
    expect(pair.find(p => p.status === "rejected").reason.status).toBe(429);
    const id = wins[0].value;
    await expect(settleModel(randomUUID(), id, 0)).rejects.toMatchObject({ status: 409 });
    await expect(modelProposal(owner, input)).rejects.toMatchObject({ status: 429 });
    expect(callLLM).not.toHaveBeenCalled();
    expect(await settleModel(owner, id, 0)).toBe(true);
    await expect(settleModel(owner, id, 0)).rejects.toMatchObject({ status: 409 });
    await expect(reserve(NaN)).rejects.toMatchObject({ status: 429 });
    expect(await reserve(dailyTokens)).toEqual(expect.any(String));
  });

  it("refuses further calls for the day if the meter exceeds the reserved upper bound", async () => {
    const { rows: [d] } = await db.query("INSERT INTO adapter_definitions(user_id,name,kind) VALUES ($1,'Draft','newsletter') RETURNING id", [owner]);
    const reserve = () => transaction(c => reserveModel(c, owner, d.id, 1000));
    const first = await reserve(), other = await reserve();
    expect(await settleModel(owner, first, 1001)).toBe(false);
    expect(await settleModel(owner, other, 0)).toBe(true);
    await expect(modelProposal(owner, input)).rejects.toMatchObject({ status: 429 });
    expect(callLLM).not.toHaveBeenCalled();
  });
});
