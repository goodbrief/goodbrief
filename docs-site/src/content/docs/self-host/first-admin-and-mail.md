---
title: "How do I approve the first administrator and later signups?"
description: "Grant the first GoodBrief administrator access and review verified signups with or without Resend."
answer: "Sign up in the reader, verify your email with Firebase, then run the operator command for that account. Later signups need administrator approval within 24 hours. You can review them in the reader when signup mail is unavailable."
---

## Grant the first administrator

1. Create the account in the reader, complete Firebase email verification and return to the reader so GoodBrief creates the pending profile.
2. Use a trusted operator environment with the compiled API and access to the same installation's Firebase project and database. Set `GCP_PROJECT` and supply Firebase Admin application default credentials that can read and list users and update custom claims. Supply `DATABASE_URL` through the environment. The operator's database role needs to read and update profiles, lock and write admin roles, and insert audit entries.
3. From the `api` directory, run one command for the intended account. Use its exact signup email or Firebase UID.

```sh
node dist/scripts/promoteFirstAdmin.js --email reader@example.com
```

To select by UID, replace `--email reader@example.com` with `--uid '<firebase-uid>'`. Sign out and back in to refresh the Firebase token, then open **Settings → Administration → Access**.

The command checks existing database roles and Firebase admin claims. It approves the selected profile, clears its pending link and records the role and audit entry in one transaction. It then adds the Firebase `admin` claim while preserving other claims. If the claim update fails, the database role already grants access. Rerun for the same account after restoring Firebase access. A completed run can be repeated.

If another admin exists, the command stops. Use `--force` only for an intentional additional grant. The verified-email, enabled-account and profile checks still apply.

## Review a signup

Firebase handles email verification independently of Resend. A verified signup stays pending until approved. Its approval window ends 24 hours after signup. Daily cleanup rejects and deletes expired requests.

- With signup mail configured, GoodBrief sends a review link to `SIGNUP_APPROVAL_EMAIL`. Open the link and confirm the decision. GoodBrief sends an approval confirmation to the verified user.
- Without the `RESEND_API_KEY` secret or a signup approval recipient, open **Settings → Administration → Access**. Enter the exact pending signup email and choose **Approve signup**. The reader checks for approval while the user waits. With the Resend key absent, GoodBrief skips signup notifications and logs a notice.

For signup review mail, mount an independent secret with at least 32 random bytes through `SIGNUP_DECISION_KEY_SECRET_REF`. Use the same version across API instances. Keep that version until all pending mail attempts finish or expire so retried messages retain their original links.

In production the API reads the optional Resend key from its Secret Manager mount. A failed read of a configured mount requires operator attention. See the [Google Cloud architecture](/self-host/architecture/) and the [self-host setup tracker](https://github.com/goodbrief/goodbrief/issues/39).

## Enterprise interest mail

The marketing page's enterprise inquiry form posts to `POST /api/public/enterprise-interest`. To deliver submissions, configure both `RESEND_API_KEY` (via `RESEND_API_KEY_SECRET_REF` in production) and `ENTERPRISE_INTEREST_EMAIL` on the API service. Set `MARKETING_ORIGIN` if your marketing site runs on a different HTTPS origin than the default.

If either the Resend key or `ENTERPRISE_INTEREST_EMAIL` is unset, the endpoint returns HTTP `503` without storing or logging the submitted fields and emits one bounded operator notice. Submissions are forwarded directly to `ENTERPRISE_INTEREST_EMAIL` with `reply_to` set to the submitter's address; no auto-reply is sent and no database records are written.
