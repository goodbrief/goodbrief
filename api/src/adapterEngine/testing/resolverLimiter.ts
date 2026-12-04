import type { ResolverLimiter } from "../helpers/resolveRedirects.js";

/** Fixed one-minute windows for replay. Share an instance across runs to share quotas. */
export function memoryLimiter(max = { owner: 16, definition: 16, destination: 16 }, now = () => 0): ResolverLimiter {
  let window = -1;
  const counts = new Map<string, number>();
  return { async consume(owner, definition, origin) {
    const next = Math.floor(now() / 60_000);
    if (next !== window) { counts.clear(); window = next; }
    const quotas: [string, number][] = [
      [JSON.stringify(["owner", owner]), max.owner],
      [JSON.stringify(["definition", owner, definition]), max.definition],
      [JSON.stringify(["destination", origin]), max.destination],
    ];
    if (quotas.some(([key, limit]) => (counts.get(key) ?? 0) >= limit)) return false;
    for (const [key] of quotas) counts.set(key, (counts.get(key) ?? 0) + 1);
    return true;
  } };
}
