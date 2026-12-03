/** In-process delegation only. No header, token, URL or serialized value can
 * create this capability. Each exact Request object has one owner and lifetime.
 * Callers must authorize their operation before invoking a fixed user router. */
const principals = new WeakMap<Request, string>();
export function internalRequestOwner(request: Request): string | undefined {
  return principals.get(request);
}
export async function withInternalUserRequest<T>(
  userId: string, request: Request, run: () => Promise<T>,
): Promise<T> {
  if (!userId || principals.has(request)) throw new Error('Invalid internal user request');
  principals.set(request, userId);
  try { return await run(); } finally { principals.delete(request); }
}
