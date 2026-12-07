# Enterprise interest endpoint

`POST /api/public/enterprise-interest` accepts enterprise implementation inquiries from the static marketing page (`site/home.html`) and delivers them to the configured operator inbox through Resend.

## Cross-origin transport

To avoid widening the global API CORS allowlist, WebAuthn origins or the edge worker preflight policy, the browser sends a CORS simple request:

- Method: `POST`
- Header: `Content-Type: text/plain;charset=UTF-8`
- Body: JSON string (`name`, `email`, `company`, `message`, `website`, `openedAt`), capped at 8 KiB in both global `requestLimits` and the route handler.

The route parses the JSON body itself, sets `Cache-Control: no-store` and `Vary: Origin`, and validates the `Origin` header when present:

- Allowed origins: `MARKETING_ORIGIN` and its `www.` host (default `https://goodbrief.co`, validated with `validateOrigin`) or a configured reader origin (`readerOrigins()`).
- Foreign origins receive HTTP `403` with no `Access-Control-Allow-Origin` header.
- Allowed origins receive `Access-Control-Allow-Origin` echoed to that exact origin only.

## Validation and spam protection

The marketing page uses no Turnstile, CAPTCHA or third-party scripts (`script-src 'self'`). Spam and abuse controls live on the API route:

- **Strict validation**: `name` (1–100 chars), `company` (1–150 chars), `email` (3–254 chars, pragmatic single-address pattern rejecting CR/LF, commas, angle brackets, whitespace and control characters) and `message` (1–2000 chars). Control characters are stripped and unknown keys are ignored.
- **Honeypot**: an off-screen `website` field (`tabindex="-1"`, `autocomplete="off"`, `aria-hidden="true"`). Non-empty values return HTTP `200 { "ok": true }` silently without sending mail.
- **Minimum fill time**: the client records `openedAt` (epoch ms) when the modal opens. Submissions arriving under 3 seconds or more than 24 hours after `openedAt` (or with a missing/non-finite value) return HTTP `200 { "ok": true }` silently without sending mail.
- **In-process rate limits**: bounded per-instance maps using an HMAC-SHA256 hash of `clientAddress(c, "rate-limit")` (raw IPs are never logged or persisted). Limits are 3 requests per 10 minutes per hashed caller and 20 requests per hour globally; excess requests receive HTTP `429` with `Retry-After`.

## Mail delivery and privacy

- Uses `RESEND_API_KEY` (via `signupMailKey()`) and `ENTERPRISE_INTEREST_EMAIL`. Missing configuration returns HTTP `503` with one bounded operator notice.
- Sends exactly one email to `ENTERPRISE_INTEREST_EMAIL` with `from: "GoodBrief <accounts@example.com>"` (substituted by downstream deployment config), `reply_to` set to the submitter's email, a control-stripped length-capped subject, plain text + HTML-escaped body, and a deterministic `Idempotency-Key` hashed from the submission payload and `openedAt`. No auto-reply is sent to the submitter.
- Non-2xx Resend responses or network errors return HTTP `502` with a generic error and a bounded sanitized log entry containing no submitter data or provider response body.
- Submitter personal data is never logged, written to the database, or sent to analytics.
