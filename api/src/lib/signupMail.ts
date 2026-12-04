import { getSecret } from "./secrets.js";

export async function signupMailKey(): Promise<string> {
  const key = await getSecret("RESEND_API_KEY", "optional");
  return key.trim() ? key : "";
}

export async function signupRequestMail() {
  const key = await signupMailKey();
  const recipient = process.env.SIGNUP_APPROVAL_EMAIL;
  return key && recipient?.trim() ? { key, recipient } : null;
}

// Pending readers poll every five seconds. Keep the operator notice bounded.
let nextNotice = 0;
export function noticeMissingSignupMail() {
  if (Date.now() < nextNotice) return;
  console.info("Signup mail skipped because mail is not configured. Review pending signups in Administration → Users.");
  nextNotice = Date.now() + 5 * 60_000;
}
