// Local config so vitest doesn't walk up and load the repo-root
// vitest.config.ts (which belongs to the frontend and imports vitest from the
// ROOT node_modules — not installed in the api CI job).
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    env: {
      GCP_PROJECT: "example-project",
      CLOUD_RUN_API_URL: "https://origin.example.com",
      ADMIN_ALERT_EMAIL: "alerts@example.com",
      SIGNUP_APPROVAL_EMAIL: "approvals@example.com",
      API_BASE_URL: "https://api-app.goodbrief.co",
      OWNER_USER_ID: "00000000-0000-4000-8000-000000000001",
    },
    include: ["src/**/*.test.ts"],
  },
});
