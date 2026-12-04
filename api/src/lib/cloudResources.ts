import { resolveScheduleTimeZone } from "./scheduleTimeZone.js";

export const scheduleTimeZone = resolveScheduleTimeZone("SCHEDULE_TIME_ZONE", process.env.SCHEDULE_TIME_ZONE);

// Resolve deployment settings when their feature is used. Report a broken setting
// once per process, even where the caller must return a generic delivery/auth error.
const reported = new Set<string>();

export function invalidDeploymentSetting(name: string, expected: string): never {
  const message = `Invalid deployment setting ${name}: expected ${expected}`;
  if (!reported.has(name)) {
    console.error(message);
    reported.add(name);
  }
  throw new Error(message);
}

function setting(name: string, fallback: string, form: RegExp): string {
  const value = process.env[name] || fallback;
  if (form.test(value)) return value;
  return invalidDeploymentSetting(name, form.source);
}

const runName = /^[a-z]([-a-z0-9]{0,61}[a-z0-9])?$/;
const accountEmail = /^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/;

export function cloudRegion(): string {
  return setting("GCP_REGION", "europe-west6", /^[a-z]+-[a-z]+\d+$/);
}

export function storyTasksQueue(): string {
  return setting("STORY_TASKS_QUEUE", "goodbrief-stories", /^[A-Za-z0-9-]{1,100}$/);
}

export function recapJobName(): string {
  return setting("RECAP_JOB_NAME", "goodbrief-recap-worker", runName);
}

export function schedulerServiceAccount(project: string): string {
  return setting("SCHEDULER_SERVICE_ACCOUNT", `goodbrief-api@${project}.iam.gserviceaccount.com`, accountEmail);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isPdfWorkerUrl(endpoint: string): boolean {
  try {
    const service = escapeRegex(setting("PDF_WORKER_SERVICE", "goodbrief-parser", runName));
    const region = escapeRegex(cloudRegion());
    // The legacy generated hostname has an opaque suffix. Only the numbered
    // Cloud Run hostname carries a region name that can be compared here.
    return new RegExp(`^https://${service}-(?:[a-z0-9-]+\\.a|\\d+\\.${region})\\.run\\.app$`).test(endpoint);
  } catch {
    return false;
  }
}

export function backupApiEnabled(): boolean {
  const value = process.env.BACKUP_API_ENABLED || "true";
  if (value === "true") return true;
  if (value === "false") return false;
  return invalidDeploymentSetting("BACKUP_API_ENABLED", "true or false");
}

export function adapterEngineMode(): "off" | "shadow" | "on" {
  const value = process.env.ADAPTER_ENGINE || "off";
  if (value === "off" || value === "shadow" || value === "on") return value;
  return invalidDeploymentSetting("ADAPTER_ENGINE", "off, shadow or on");
}
