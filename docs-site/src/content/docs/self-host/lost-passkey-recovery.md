---
title: "Lost passkey recovery"
description: "Recover access to a self-hosted GoodBrief account after losing a passkey."
answer: "Try another registered passkey or a trusted authenticator app. If every method is lost, the installation operator can verify the owner and reset the account’s security methods."
---

A passkey on another device can still sign you in. Choose the phone or QR code option in the browser’s passkey prompt. If you enrolled an authenticator app in GoodBrief, you can also sign in with your password and its code. Resetting your password keeps two-factor protection in place.

Keep a second passkey on another device. Operators can enable the TOTP provider in Identity Platform so owners can enroll an app under **Settings → Account & security → Security** while they still have access.

## Operator reset

Use this last resort only after independently verifying the account owner and confirming the intended installation and account. The reset removes all of that account’s passkeys, trusted authenticators, pending security challenges and native Firebase MFA factors. It revokes Firebase refresh tokens.

From the compiled API directory in a trusted operator environment, supply the installation’s `DATABASE_URL` and `GCP_PROJECT` and Firebase Admin credentials with permission to read and update users and revoke sessions. The database login needs to lock the profile and delete the account’s security rows. Select exactly one account by UID or email.

```sh
node dist/scripts/resetAccountSecurity.js --email reader@example.com --confirm
```

For a UID, replace `--email reader@example.com` with `--uid '<firebase-uid>'`. The command reports counts. The database changes commit together after Firebase clears the factors and revokes tokens. If a step fails, Firebase may already have changed. Restore operator access and repeat for the same account.

After a successful reset, sign in again with your password and register replacement methods.
