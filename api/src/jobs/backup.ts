import { backupUsers } from "../lib/backupUsers.js";

try {
  await backupUsers();
} catch {
  // The exporter already logged the failed stage without the provider response.
  process.exitCode = 1;
}
