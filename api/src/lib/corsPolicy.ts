import { CORS_POLICY, readerOrigins } from "./publicOrigins.js";
export { CORS_POLICY };

export function corsOrigin(origin: string): string | null {
  const allowed = readerOrigins().includes(origin)
    || (process.env.NODE_ENV !== "production" && CORS_POLICY.localOrigins.includes(origin));
  return allowed ? origin : null;
}
