import { performance } from "node:perf_hooks";
type Stage = "public_origins" | "application_import" | "firebase" | "required_secrets" | "security_schema" | "listen";
/** Fixed stage names and numbers only: never log credentials, SQL or errors. */
export class StartupTimings {
  private readonly began = performance.now();
  async step<T>(stage: Stage, work: () => T | Promise<T>): Promise<T> {
    const began = performance.now();
    try { const value = await work(); this.record(stage, began, "ok"); return value; }
    catch (error) { this.record(stage, began, "failed"); throw error; }
  }
  private record(stage: Stage, began: number, status: string) {
    console.log(JSON.stringify({goodbrief_startup_stage:stage,status,
      duration_ms:Math.round(performance.now()-began),elapsed_ms:Math.round(performance.now()-this.began)}));
  }
}
