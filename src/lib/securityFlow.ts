// Hold the gate during a security operation. Recheck the current session once
// all outstanding operations finish, including after errors and cancellation.
let active = 0;
export function securityChangeActive() { return active > 0; }

export async function duringSecurityChange<T>(run: () => Promise<T>): Promise<T> {
  active++;
  try { return await run(); }
  finally {
    active--;
    if (!active) window.dispatchEvent(new Event("goodbrief:security-recheck"));
  }
}
