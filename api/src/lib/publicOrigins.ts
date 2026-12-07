// The standalone edge Worker has the same default preflight policy.
export const CORS_POLICY = {
  origins: ["https://app.goodbrief.co"],
  localOrigins: ["http://localhost:5173", "http://localhost:8080"],
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  headers: ["Content-Type", "Authorization"],
  maxAge: 600,
};

export const DEFAULT_PUBLIC_API_ORIGIN = "https://api-app.goodbrief.co";
export const DEFAULT_MARKETING_ORIGIN = "https://goodbrief.co";
const dnsLabel = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const dnsHost = new RegExp(`^(?:${dnsLabel}\\.)*${dnsLabel}$`, "i");
const loopbacks = ["localhost", "127.0.0.1", "[::1]"];
const reported = new Set<string>();

function invalid(name: string, form: string): never {
  const message = `Invalid deployment setting ${name}: expected ${form}`;
  if (!reported.has(name)) {
    console.error(message);
    reported.add(name);
  }
  throw new Error(message);
}

// Validate the supplied spelling before URL normalization can erase a path,
// credentials or whitespace. The result is safe to embed in a CSP source list.
export function validateOrigin(name: string, value: string, allowLoopbackHttp = false): string {
  const url = URL.parse(value);
  if (!url || !/^https?:\/\/(?:[a-z\d.-]+|\[[a-f\d:]+\])(?::\d+)?\/?$/i.test(value)
    || /\s/.test(value) || url.hostname.length > 253
    || (!dnsHost.test(url.hostname) && !url.hostname.startsWith("["))
    || (url.protocol !== "https:" && !(allowLoopbackHttp && loopbacks.includes(url.hostname)))) {
    invalid(name, `an HTTPS origin with no credentials, path, query or fragment${allowLoopbackHttp ? " (loopback HTTP is allowed locally)" : ""}`);
  }
  return url.origin;
}

function setting(name: string, fallback?: string): string {
  const value = process.env[name] || fallback;
  if (!value) invalid(name, "an explicit HTTPS origin");
  return validateOrigin(name, value, process.env.NODE_ENV !== "production");
}

export function publicApiOrigin(): string {
  const local = process.env.NODE_ENV !== "production" ? `http://localhost:${process.env.PORT || 8080}` : undefined;
  return setting("API_BASE_URL", local);
}

export function publicAppOrigin(): string {
  return setting("APP_ORIGIN", process.env.NODE_ENV === "production" ? CORS_POLICY.origins[0] : "http://localhost:8080");
}

// These paths historically used the public addresses even outside production.
export function readerOrigin(): string {
  return setting("APP_ORIGIN", CORS_POLICY.origins[0]);
}

export function deliveryApiOrigin(): string {
  return setting("API_BASE_URL", DEFAULT_PUBLIC_API_ORIGIN);
}

export function imageApiOrigin(): string {
  return process.env.PUBLIC_API_BASE ? setting("PUBLIC_API_BASE") : deliveryApiOrigin();
}

export function readerOrigins(): string[] {
  const extra = process.env.ADDITIONAL_READER_ORIGINS;
  return [readerOrigin(), ...(extra ? extra.split(",").map(value =>
    validateOrigin("ADDITIONAL_READER_ORIGINS", value.trim())) : [])];
}

export function marketingOrigin(): string {
  return setting("MARKETING_ORIGIN", DEFAULT_MARKETING_ORIGIN);
}

export function webauthnConfig() {
  if (process.env.NODE_ENV !== "production" && process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    if (process.env.WEBAUTHN_RP_ID && process.env.WEBAUTHN_RP_ID !== "localhost") {
      invalid("WEBAUTHN_RP_ID", "localhost when using the local Auth emulator");
    }
    return { rpID: "localhost", origins: CORS_POLICY.localOrigins };
  }
  const readers = readerOrigins();
  const primary = new URL(readers[0]);
  if (primary.protocol !== "https:" || loopbacks.includes(primary.hostname)) {
    invalid("APP_ORIGIN", "an HTTPS reader origin for WebAuthn outside the local Auth emulator");
  }
  const rpID = process.env.WEBAUTHN_RP_ID || primary.hostname;
  const hosts = readers.map(origin => new URL(origin).hostname);
  const bound = (host: string) => host === rpID || host.endsWith(`.${rpID}`);
  if (!dnsHost.test(rpID) || !hosts.includes(rpID) || !bound(primary.hostname)) {
    invalid("WEBAUTHN_RP_ID", "an exact reader hostname equal to the primary reader host or its parent domain");
  }
  return { rpID, origins: readers.filter((_, i) => bound(hosts[i])) };
}

// Existing subscriptions include both historical Cloud Run hostname formats.
// A renamed service gains only its configured native host, never a wildcard.
export function isNativePodcastHost(url: URL): boolean {
  const native = process.env.CLOUD_RUN_API_URL;
  const configuredHost = native && new URL(validateOrigin("CLOUD_RUN_API_URL", native)).host;
  return url.hostname.endsWith(".run.app") && (url.hostname.startsWith("goodbrief-api-") || url.host === configuredHost);
}

export function podcastApiOrigin(): string {
  const origin = deliveryApiOrigin();
  if (isNativePodcastHost(new URL(origin))) {
    invalid("API_BASE_URL", "a public podcast origin distinct from the native redirect host");
  }
  return origin;
}
