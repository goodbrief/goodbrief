// Mirrored in the standalone Worker; CI verifies equality without build tooling.
export const CORS_POLICY = {
  "origins": ["https://app.goodbrief.co"],
  "localOrigins": ["http://localhost:5173", "http://localhost:8080"],
  "methods": ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  "headers": ["Content-Type", "Authorization"],
  "maxAge": 600
};

export function corsOrigin(origin: string): string | null {
  const allowed = CORS_POLICY.origins.includes(origin)
    || (process.env.NODE_ENV !== "production" && CORS_POLICY.localOrigins.includes(origin));
  return allowed ? origin : null;
}
