# Handoff

Main includes the enterprise-interest card and native dialog inquiry form in
site/home.html and site/open-source/landing.js, and the public endpoint
POST /api/public/enterprise-interest that mails each submission through Resend.
Details are in docs/enterprise-interest.md.

The route accepts text/plain or JSON up to 8 KiB, allows only the marketing origin
(and its www host) or a reader origin, validates and length-caps every field, and
ignores honeypot or too-fast submissions without mailing. Rate limits are in-process,
per hashed caller and global. Without RESEND_API_KEY or ENTERPRISE_INTEREST_EMAIL it
returns 503. It sends one email with reply_to and no auto-reply, stores nothing and
logs no submitter data. Global CORS and the edge preflight policy are unchanged.

site/_headers allows connect-src to the API origin only, and scripts/site.test.mjs
pins that single call. The route file carries the mail sender placeholder, so a
hosted layer must list it for substitution. Its test checks the sender's shape, not
the literal, so it passes in a composed tree.

Next: pin this commit in a private release.
