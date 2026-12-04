import { describe,it,expect,vi } from "vitest";
import { readFileSync } from "node:fs";
import { StartupTimings } from "../startup.js";
describe("bounded startup telemetry and security readiness",()=>{
  it("records fixed stage/status/numeric timings without error content",async()=>{
    const log=vi.spyOn(console,"log").mockImplementation(()=>{});
    try {
      const timing=new StartupTimings();expect(await timing.step("firebase",()=>42)).toBe(42);
      await expect(timing.step("security_schema",()=>{throw new Error("PRIVATE-DIAGNOSTIC");})).rejects.toThrow();
      const rows=log.mock.calls.map(([v])=>JSON.parse(v));
      expect(rows).toHaveLength(2);expect(rows[1]).toMatchObject({goodbrief_startup_stage:"security_schema",status:"failed"});
      expect(rows[0].duration_ms).toBeGreaterThanOrEqual(0);expect(JSON.stringify(rows)).not.toContain("PRIVATE");
    } finally {log.mockRestore();}
  });
  it("keeps the MFA schema check before listening and maintenance in its existing request",()=>{
    const entry=readFileSync(new URL('../../index.ts',import.meta.url),'utf8');
    expect(entry.indexOf('step("security_schema"')).toBeLessThan(entry.indexOf('step("listen"'));
    expect(entry).toContain('auth_passkeys p, auth_totp_factors t, auth_security_challenges c WHERE false');
    expect(entry).not.toContain('evaluateAdminAlerts');
    const scheduled=readFileSync(new URL('../../routes/digests.ts',import.meta.url),'utf8');
    expect(scheduled).toContain('await evaluateAdminAlerts()');
    expect(entry).not.toContain('"RESEND_API_KEY"');expect(entry).not.toContain('"YOUTUBE_API_KEY"');
    expect(entry).toContain("await preloadSecrets(requiredIngressSecrets())");
  });
});
