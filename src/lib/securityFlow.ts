// Reauthentication can temporarily replace the main Firebase session with a
// password-only session. Defer the UI gate while an authorized settings flow
// completes; the server continues enforcing its policy on every request.
let active = 0;
export function securityChangeActive() { return active > 0; }
export function holdSecurityChange() {
  active++;
  let released = false;
  return () => {
    if (released) return;
    released = true; active--;
    if (!active) window.dispatchEvent(new Event("goodbrief:security-recheck"));
  };
}
export async function duringSecurityChange<T>(run: () => Promise<T>): Promise<T> {
  const release = holdSecurityChange();
  try { return await run(); }
  finally {
    release();
  }
}
