import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ readFile: vi.fn() }));
vi.mock("node:fs/promises", () => ({ readFile: state.readFile }));
beforeEach(() => {
  vi.resetModules(); state.readFile.mockReset();
  vi.stubEnv("NODE_ENV", "production");
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-05T12:00:00Z"));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
describe("native rotating service secret mounts", () => {
  it("reads only the exact mounted capability and preserves bytes", async () => {
    const { getSecret } = await import("../secrets.js");
    state.readFile.mockResolvedValue('fixture with "quotes"\n');
    expect(await getSecret("CRON_SECRET")).toBe('fixture with "quotes"\n');
    expect(state.readFile).toHaveBeenCalledWith("/etc/goodbrief-secrets/CRON_SECRET/value", "utf8");
  });
  it("sees rotation after five minutes without redeploy or startup env fallback", async () => {
    const { getSecret } = await import("../secrets.js");
    vi.stubEnv("CRON_SECRET", "stale-startup-fixture");
    state.readFile.mockResolvedValueOnce("first-fixture").mockResolvedValueOnce("rotated-fixture");
    expect(await getSecret("CRON_SECRET")).toBe("first-fixture");
    vi.advanceTimersByTime(299999);
    expect(await getSecret("CRON_SECRET")).toBe("first-fixture");
    expect(state.readFile).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(await getSecret("CRON_SECRET")).toBe("rotated-fixture");
  });
  it("never serves expired cache or environment after a mount read fails", async () => {
    const { getSecret } = await import("../secrets.js");
    vi.stubEnv("EDGE_TOKEN", "stale-startup-fixture");
    state.readFile.mockResolvedValueOnce("first-fixture");
    await getSecret("EDGE_TOKEN"); vi.advanceTimersByTime(300001);
    state.readFile.mockRejectedValue(new Error("PRIVATE-MOUNT-DIAGNOSTIC"));
    await expect(getSecret("EDGE_TOKEN")).rejects.toThrow("Required service secret is unavailable: EDGE_TOKEN");
    await expect(getSecret("EDGE_TOKEN")).rejects.not.toThrow("PRIVATE-MOUNT-DIAGNOSTIC");
    state.readFile.mockResolvedValue("recovered-fixture");
    expect(await getSecret("EDGE_TOKEN")).toBe("recovered-fixture");
  });
  it.each(["../DB_PASSWORD", "DB_PASSWORD", "gemini", "UNKNOWN", "CRON_SECRET/value", ""]) (
    "rejects undeclared names before touching the filesystem: %s", async (name) => {
      const { getSecret } = await import("../secrets.js");
      await expect(getSecret(name)).rejects.toThrow("Unsupported service secret");
      expect(state.readFile).not.toHaveBeenCalled();
    });
  it.each(["", "x".repeat(65537)])("rejects empty or oversized mounted values without caching", async (value) => {
    const { getSecret } = await import("../secrets.js");
    state.readFile.mockResolvedValue(value);
    await expect(getSecret("RESEND_API_KEY")).rejects.toThrow("Required service secret is unavailable");
    state.readFile.mockResolvedValue("fixed-fixture");
    expect(await getSecret("RESEND_API_KEY")).toBe("fixed-fixture");
  });
  it("treats only a missing or empty optional mail mount as unset", async () => {
    const { getSecret } = await import("../secrets.js");
    vi.stubEnv("RESEND_API_KEY", "stale-fixture");
    state.readFile.mockRejectedValueOnce(Object.assign(new Error(), { code: "ENOENT" })).mockResolvedValueOnce("");
    expect(await getSecret("RESEND_API_KEY", "optional")).toBe("");
    expect(await getSecret("RESEND_API_KEY", "optional")).toBe("");
    state.readFile.mockRejectedValueOnce(Object.assign(new Error(), { code: "EACCES" })).mockResolvedValueOnce("x".repeat(65537));
    for (let i = 0; i < 2; i++) {
      await expect(getSecret("RESEND_API_KEY", "optional")).rejects.toThrow("Required service secret is unavailable: RESEND_API_KEY");
    }
  });
  it("supports declared local env fixtures without network or filesystem access", async () => {
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("X_CLIENT_ID", "local-fixture");
    const { getSecret } = await import("../secrets.js");
    expect(await getSecret("X_CLIENT_ID")).toBe("local-fixture");
    expect(state.readFile).not.toHaveBeenCalled();
  });
  it("preloads the required auth secrets through the same reader", async () => {
    const { preloadSecrets, getSecret } = await import("../secrets.js");
    state.readFile.mockResolvedValue("preload-fixture");
    await preloadSecrets(["CRON_SECRET", "EDGE_TOKEN"]);
    expect(state.readFile).toHaveBeenCalledTimes(2);
    await getSecret("CRON_SECRET"); expect(state.readFile).toHaveBeenCalledTimes(2);
  });
});
