# Handoff

Branch feat/enterprise-interest starts at 28261f1b (main after the ruleset note).
It adds an enterprise-interest card and a native dialog inquiry form to
site/home.html and site/open-source/landing.js, and the public endpoint
POST /api/public/enterprise-interest that mails each submission through Resend.
Details are in docs/enterprise-interest.md.

The route accepts text/plain or JSON up to 8 KiB, allows only the marketing origin
(and its www host) or a reader origin, validates and length-caps every field, and
ignores honeypot or too-fast submissions without mailing. Rate limits are in-process,
per hashed caller and global. Without RESEND_API_KEY or ENTERPRISE_INTEREST_EMAIL it
returns 503. It sends one email with reply_to and no auto-reply, stores nothing and
logs no submitter data. Global CORS and the edge preflight policy are unchanged.

site/_headers now allows connect-src to the API origin only, and scripts/site.test.mjs
pins that single call. The recipient comes from the private hosting layer, which also
maps the sender placeholder for the new route file.

Next: CI, fast-forward landing, then the private pin and release.
