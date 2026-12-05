# Signup decision cutover

Reserve a maintenance window for all profile traffic. Both migrations need an exclusive lock on
`public.profiles` during the update and index build. Allow time for the table size and active
transactions. The two-second lock timeout bounds lock acquisition. Once acquired, the lock
lasts until commit. Run the scripts as the table owner with `psql -X -v ON_ERROR_STOP=1`.

1. Stage the matching API. For installations that send signup review mail, bind
   `SIGNUP_DECISION_KEY_SECRET_REF` to a dedicated secret containing at least 32 random
   bytes encoded as text. Use the same version on all instances. A pending mail attempt
   freezes its recipient, link and message. Drain outstanding attempts or allow them to
   expire before rotating this signing key or changing the mail recipient. Verify that
   request logs omit decision-link paths. Mailboxes and earlier backups have their own retention.
2. Gate traffic to the old API, including **all approval-status reads**, even for approved
   readers. Pause profile creation, both decision links, manual approval, scheduled expiry
   and first-admin promotion. Drain in-flight requests, jobs and operator commands. Keep
   both revisions out of traffic during the schema change.
3. Check for shared UUIDs before upgrade. This query returns a count only.

   ```sql
   SELECT count(*) AS groups_requiring_reissue FROM (
     SELECT 1 FROM public.profiles WHERE approval_token IS NOT NULL
     GROUP BY approval_token HAVING count(*) > 1 AND bool_or(
       NOT approved AND signup_rejected_at IS NULL AND approval_email_sent
       AND created_at + interval '24 hours' > statement_timestamp())
   ) AS shared;
   ```

   If positive, keep the gate closed. With operator approval, mark the pending members
   of those groups for new mail, then repeat the check. The next verified poll after
   upgrade issues a fresh link. Existing unrelated links retain their original deadline.

   ```sql
   BEGIN;
   SET LOCAL lock_timeout = '2s';
   WITH shared AS (
     SELECT approval_token FROM public.profiles WHERE approval_token IS NOT NULL
     GROUP BY approval_token HAVING count(*) > 1 AND bool_or(
       NOT approved AND signup_rejected_at IS NULL AND approval_email_sent
       AND created_at + interval '24 hours' > statement_timestamp())
   )
   UPDATE public.profiles SET approval_email_sent = false, approval_token = gen_random_uuid()
   WHERE approval_token IN (SELECT approval_token FROM shared)
     AND NOT approved AND signup_rejected_at IS NULL
     AND created_at + interval '24 hours' > statement_timestamp();
   COMMIT;
   ```

4. Apply `signup-decision-tokens.up.sql`. If it fails, stop the switch and confirm rollback.
   On lock timeout, reschedule after the blocking transaction finishes. On success, route
   exclusively to the new revision behind the gate. Check startup readiness, an approved
   reader's status and a pending verified signup, including configured mail delivery or
   manual review. Then reopen traffic and resume jobs and operator commands.

For rollback, gate the same traffic and drain the new API, jobs and operator commands.
Apply `signup-decision-tokens.down.sql` before starting the previous revision. After
commit, route exclusively to that revision, verify both reader states, then reopen.
Eligible pending signups receive fresh UUIDs and the next verified status poll sends
replacement mail. Previously issued links must be replaced. A lock timeout leaves the
starting schema intact in either direction.
