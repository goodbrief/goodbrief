import { StartupTimings } from "./lib/startup.js";
import { imageApiOrigin, publicApiOrigin, publicAppOrigin, readerOrigins, webauthnConfig } from "./lib/publicOrigins.js";
import { apiIngress, loadBalancerApiUrl, requiredIngressSecrets } from "./lib/apiIngress.js";

async function start() {
  const timing = new StartupTimings();
  await timing.step("public_origins", () => {
    if (apiIngress() === "load-balancer") loadBalancerApiUrl();
    publicApiOrigin();
    publicAppOrigin();
    readerOrigins();
    if (process.env.NODE_ENV === "production" || process.env.WEBAUTHN_RP_ID) webauthnConfig();
    imageApiOrigin();
  });
  const { app } = await timing.step("application_import", () => import("./app.js"));
  const { initFirebase } = await import("./lib/firebase.js");
  const { preloadSecrets } = await import("./lib/secrets.js");
  const { query } = await import("./lib/db.js");
  const { serve } = await import("@hono/node-server");
  await timing.step("firebase", () => initFirebase());
  await timing.step("required_secrets", async () => {
    if (process.env.NODE_ENV === "production") await preloadSecrets(requiredIngressSecrets());
  });
  // Still fail closed before listening if the required MFA schema is absent.
  await timing.step("security_schema", () => query(`SELECT p.id, p.user_id, p.credential_id, p.public_key, p.counter,
    p.transports, p.name, p.created_at, p.last_used_at, t.user_id, t.factor_uid,
    c.id, c.user_id, c.kind, c.challenge, c.factor_ids, c.expires_at
    FROM auth_passkeys p, auth_totp_factors t, auth_security_challenges c WHERE false`));
  // Maintenance/mail remains in the existing hourly request and urgent-error
  // path. Never fire-and-forget background work on request-based Cloud Run.
  const port = parseInt(process.env.PORT || "8080", 10);
  await timing.step("listen", () => new Promise<void>((resolve) => {
    serve({ fetch: app.fetch, port }, () => resolve());
  }));
  console.log(`GoodBrief API running on port ${port}`);
}
start().catch(() => {
  console.error("API startup failed; see the failed startup stage. Error details withheld.");
  process.exit(1);
});
