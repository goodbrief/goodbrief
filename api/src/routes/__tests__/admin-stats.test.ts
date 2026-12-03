import type { Context, Next } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ rows: vi.fn(), query: vi.fn() }));
vi.mock("../../lib/db.js", () => ({ queryRows: mocks.rows, query: mocks.query, queryOne: vi.fn(), getPool: vi.fn() }));
vi.mock("../../middleware/auth.js", () => ({
  requireAuth: async (_c: Context, next: Next) => next(), requireAdmin: async (_c: Context, next: Next) => next(),
  requireCron: vi.fn(), requireScheduler: vi.fn(),
}));
import { adminRoutes } from "../admin.js";
beforeEach(() => { vi.clearAllMocks(); mocks.rows.mockResolvedValue([{ source: "api", level: "error", is_critical: true, count: 3 }]); mocks.query.mockResolvedValue({ rows: [{ count: 10 }] }); });
describe("admin error periods", () => {
  it("uses the requested timestamp and aggregates counts, not grouped row count", async () => {
    const since = "2026-10-21T10:00:00.000Z";
    const response = await adminRoutes.request(`/error-logs?action=stats&since=${since}`);
    expect(response.status).toBe(200);
    expect(mocks.rows.mock.calls[0][1]).toEqual([since, false,false]);
    expect(await response.json()).toMatchObject({ since, errorStats: { api: { error: 3 } }, criticalCount: 3 });
  });
  it("uses unrestricted history only when explicitly requested", async () => {
    await adminRoutes.request("/error-logs?action=stats&since=all&include_diagnostics=true");
    expect(mocks.rows.mock.calls[0][1]).toEqual([null, true,false]);
    vi.clearAllMocks(); mocks.rows.mockResolvedValue([]);
    await adminRoutes.request("/error-logs?action=list_logs&since=all");
    expect(mocks.rows.mock.calls[0][0]).not.toContain("created_at >=");
  });
  it("retains the seven-day default for older clients", async () => {
    await adminRoutes.request("/error-logs?action=stats");
    expect(Math.abs(Date.parse(mocks.rows.mock.calls[0][1][0]) - (Date.now() - 7 * 86400_000))).toBeLessThan(2000);
  });
  it("rejects an invalid period before SQL", async () => {
    expect((await adminRoutes.request("/error-logs?action=stats&since=bad-date")).status).toBe(400);
    expect(mocks.rows).not.toHaveBeenCalled();
  });
});
