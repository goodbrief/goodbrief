import { createHash, createHmac, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { clientAddress } from "../lib/apiIngress.js";
import { c0Controls, nonTextControls } from "../lib/controlCharacters.js";
import { escapeHtml } from "../lib/html.js";
import { marketingOrigin, readerOrigins } from "../lib/publicOrigins.js";
import { signupMailKey } from "../lib/signupMail.js";

const MAX_BODY_BYTES = 8 * 1024;
const MIN_FILL_MS = 3_000;
const MAX_FILL_MS = 24 * 60 * 60 * 1000;
const CALLER_WINDOW_MS = 10 * 60_000;
const CALLER_MAX = 3;
const MAX_CALLERS = 5_000;
const GLOBAL_WINDOW_MS = 60 * 60_000;
const GLOBAL_MAX = 20;
const NOTICE_INTERVAL_MS = 5 * 60_000;
const SUBJECT_COMPANY_MAX = 80;

const ALL_CONTROLS = new RegExp(`[${c0Controls}\\u007f]`, "g");
const HAS_CONTROL = new RegExp(`[${c0Controls}\\u007f]`);
const BODY_CONTROLS = new RegExp(`[${nonTextControls}\\u007f]`, "g");
const SINGLE_EMAIL_RE = /^[^\s@<>,;:"()[\]]+@[^\s@<>,;:"()[\]]+\.[^\s@<>,;:"()[\]]+$/;

// The marketing site answers on the apex and on its www host.
function marketingOrigins(): string[] {
  const origin = marketingOrigin();
  const url = new URL(origin);
  return url.hostname.startsWith("www.") ? [origin] : [origin, `${url.protocol}//www.${url.host}`];
}

function cleanSingleLine(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(ALL_CONTROLS, "").trim();
  if (cleaned.length < 1 || cleaned.length > maxLength) return null;
  return cleaned;
}

function cleanEmail(value: unknown): string | null {
  if (typeof value !== "string" || HAS_CONTROL.test(value)) return null;
  const cleaned = value.trim();
  if (cleaned.length < 3 || cleaned.length > 254 || !SINGLE_EMAIL_RE.test(cleaned)) return null;
  const domain = cleaned.slice(cleaned.indexOf("@") + 1);
  if (domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) return null;
  return cleaned;
}

function cleanMessage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\r\n?/g, "\n").replace(BODY_CONTROLS, "").trim();
  if (cleaned.length < 1 || cleaned.length > 2000) return null;
  return cleaned;
}

export function buildEnterpriseInterestMail(input: {
  recipient: string;
  name: string;
  email: string;
  company: string;
  message: string;
}) {
  const subjectCompany = input.company.slice(0, SUBJECT_COMPANY_MAX);
  const text = [
    "New enterprise interest submission",
    "",
    `Name: ${input.name}`,
    `Work email: ${input.email}`,
    `Company: ${input.company}`,
    "",
    "Use case:",
    input.message,
  ].join("\n");
  const html = [
    "<p><strong>New enterprise interest submission</strong></p>",
    `<p><strong>Name:</strong> ${escapeHtml(input.name)}<br>`,
    `<strong>Work email:</strong> ${escapeHtml(input.email)}<br>`,
    `<strong>Company:</strong> ${escapeHtml(input.company)}</p>`,
    "<p><strong>Use case:</strong></p>",
    `<p style="white-space:pre-wrap">${escapeHtml(input.message)}</p>`,
  ].join("\n");
  return {
    from: "GoodBrief <accounts@example.com>",
    to: [input.recipient],
    reply_to: input.email,
    subject: `Enterprise interest: ${subjectCompany}`,
    text,
    html,
  };
}

export function createEnterpriseInterestRoutes() {
  const routes = new Hono();
  const salt = randomBytes(32);
  const callers = new Map<string, { resetAt: number; count: number }>();
  let globalResetAt = 0;
  let globalCount = 0;
  let nextMissingConfigNotice = 0;
  let nextDeliveryFailureLog = 0;

  routes.post(
    "/enterprise-interest",
    async (c, next) => {
      c.header("Cache-Control", "no-store");
      c.header("Vary", "Origin");
      const origin = c.req.header("Origin");
      if (origin !== undefined) {
        const allowed = marketingOrigins().includes(origin) || readerOrigins().includes(origin);
        if (!allowed) {
          c.res.headers.delete("Access-Control-Allow-Origin");
          return c.json({ error: "Forbidden" }, 403);
        }
        c.header("Access-Control-Allow-Origin", origin);
      }

      const now = Date.now();
      if (now >= globalResetAt) {
        globalResetAt = now + GLOBAL_WINDOW_MS;
        globalCount = 0;
      }
      for (const [key, entry] of callers) {
        if (now >= entry.resetAt) callers.delete(key);
      }

      // Hash the ingress client address in memory; never persist or log raw IPs.
      const callerId = createHmac("sha256", salt)
        .update(clientAddress(c, "rate-limit") || "unknown")
        .digest("hex");
      const caller = callers.get(callerId);

      if (globalCount >= GLOBAL_MAX) {
        const retryAfter = Math.max(1, Math.ceil((globalResetAt - now) / 1000));
        c.header("Retry-After", String(retryAfter));
        return c.json({ error: "Too many requests. Please try again later." }, 429);
      }
      if (caller && caller.count >= CALLER_MAX) {
        const retryAfter = Math.max(1, Math.ceil((caller.resetAt - now) / 1000));
        c.header("Retry-After", String(retryAfter));
        return c.json({ error: "Too many requests. Please try again later." }, 429);
      }
      if (!caller && callers.size >= MAX_CALLERS) {
        c.header("Retry-After", "60");
        return c.json({ error: "Too many requests. Please try again later." }, 429);
      }

      globalCount++;
      if (caller) caller.count++;
      else callers.set(callerId, { resetAt: now + CALLER_WINDOW_MS, count: 1 });

      await next();
    },
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => c.json({ error: "Request body is too large" }, 413),
    }),
    async (c) => {
      const contentType = c.req.header("Content-Type")?.split(";")[0].trim().toLowerCase();
      if (contentType !== "text/plain" && contentType !== "application/json") {
        return c.json({ error: "Unsupported media type" }, 415);
      }

      let rawBody: unknown;
      try {
        rawBody = JSON.parse(await c.req.text());
      } catch {
        return c.json({ error: "Invalid request body" }, 400);
      }
      if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
        return c.json({ error: "Invalid request body" }, 400);
      }
      const input = rawBody as Record<string, unknown>;

      // Honeypot: return silent success without mailing to avoid tipping off bots.
      if (input.website !== undefined && input.website !== null && input.website !== "") {
        return c.json({ ok: true }, 200);
      }

      const name = cleanSingleLine(input.name, 100);
      if (!name) return c.json({ error: "Please enter your name (1 to 100 characters)." }, 400);

      const email = cleanEmail(input.email);
      if (!email) return c.json({ error: "Please enter a valid work email address." }, 400);

      const company = cleanSingleLine(input.company, 150);
      if (!company) return c.json({ error: "Please enter your company (1 to 150 characters)." }, 400);

      const message = cleanMessage(input.message);
      if (!message) return c.json({ error: "Please describe your use case (1 to 2000 characters)." }, 400);

      // Minimum fill time check: treat missing, future, too-fast or stale timestamps silently.
      const openedAt = input.openedAt;
      if (typeof openedAt !== "number" || !Number.isFinite(openedAt)) {
        return c.json({ ok: true }, 200);
      }
      const elapsed = Date.now() - openedAt;
      if (elapsed < MIN_FILL_MS || elapsed > MAX_FILL_MS) {
        return c.json({ ok: true }, 200);
      }

      const key = await signupMailKey();
      const recipient = process.env.ENTERPRISE_INTEREST_EMAIL?.trim() || "";
      if (!key || !recipient) {
        const now = Date.now();
        if (now >= nextMissingConfigNotice) {
          console.info("Enterprise interest mail skipped because mail is not configured.");
          nextMissingConfigNotice = now + NOTICE_INTERVAL_MS;
        }
        return c.json({ error: "Not available right now" }, 503);
      }

      const payload = buildEnterpriseInterestMail({ recipient, name, email, company, message });
      const idempotencyHash = createHash("sha256")
        .update(JSON.stringify({ name, email, company, message, openedAt }))
        .digest("hex");

      let response: Response;
      try {
        response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          signal: AbortSignal.timeout(15_000),
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
            "Idempotency-Key": `enterprise-interest:${idempotencyHash}`,
          },
          body: JSON.stringify(payload),
        });
      } catch {
        const now = Date.now();
        if (now >= nextDeliveryFailureLog) {
          console.error("Enterprise interest mail delivery failed (network error).");
          nextDeliveryFailureLog = now + 60_000;
        }
        return c.json({ error: "Could not send your message right now. Please try again later." }, 502);
      }

      if (!response.ok) {
        const now = Date.now();
        if (now >= nextDeliveryFailureLog) {
          console.error(`Enterprise interest mail delivery failed (HTTP ${response.status}).`);
          nextDeliveryFailureLog = now + 60_000;
        }
        return c.json({ error: "Could not send your message right now. Please try again later." }, 502);
      }

      return c.json({ ok: true }, 200);
    },
  );

  return routes;
}

export const enterpriseInterestRoutes = createEnterpriseInterestRoutes();
