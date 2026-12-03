import { CORS_POLICY } from "./corsPolicy.js";

function publicOrigin(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) throw new Error(`${name} is required`);
  const url = URL.parse(value);
  const allowHttp = process.env.NODE_ENV !== "production" && url?.protocol === "http:";
  if (!url || (url.protocol !== "https:" && !allowHttp) || url.href !== `${url.origin}/`) {
    throw new Error(`${name} must be an HTTP(S) origin, with HTTPS required in production`);
  }
  return url.origin;
}

export function publicApiOrigin(): string {
  const local = process.env.NODE_ENV !== "production" ? `http://localhost:${process.env.PORT || 8080}` : undefined;
  return publicOrigin("API_BASE_URL", local);
}

export function publicAppOrigin(): string {
  const fallback = process.env.NODE_ENV === "production" ? CORS_POLICY.origins[0] : "http://localhost:8080";
  return publicOrigin("APP_ORIGIN", fallback);
}
