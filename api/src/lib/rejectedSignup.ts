import {getPool,query,queryOne,queryRows} from "./db.js";
import {deleteUserAccount,deletionAuditId} from "./userDeletion.js";
import {getAuth} from "./firebase.js";
import {noticeMissingSignupMail, signupMailKey} from "./signupMail.js";
import {escapeHtml} from "./html.js";
import {logError} from "./errorLogger.js";
import { APPROVAL_WINDOW_SQL } from "./signupDecision.js";

export const REJECTION_CLAIM_SQL = `UPDATE profiles
  SET approval_token_digest=NULL, approval_expires_at=NULL, approval_email_sent=true,
      approval_mail_attempt=NULL, approval_mail_retry_at=NULL,
      signup_rejected_at=COALESCE(signup_rejected_at,NOW()), updated_at=NOW()
  WHERE user_id=$1 AND approved=false AND (
    ($2::text IS NOT NULL AND approval_token_digest=$2 AND ${APPROVAL_WINDOW_SQL}) OR
    ($2::text IS NULL AND (created_at<=NOW()-INTERVAL '24 hours' OR signup_rejected_at IS NOT NULL)))
  RETURNING user_id,display_name,rejection_email_sent_at`;

/** Only the already-claimed denial state is eligible. Pending approvals and
 * real users must never be purged by the rejection path. The caller invalidates
 * the approval capability and disables Firebase before sending the email. */
export async function purgeRejectedSignup(userId:string) {
  const profile=await queryOne("SELECT approved,signup_rejected_at FROM profiles WHERE user_id=$1",[userId]);
  if(!profile || profile.approved!==false || !profile.signup_rejected_at) {
    throw new Error("Account is not a confirmed rejected signup");
  }
  // Preserve the profile as durable retry state until Firebase deletion has
  // succeeded. The canonical eraser safely accepts an already-missing identity.
  try { await getAuth().deleteUser(userId); }
  catch(error:unknown) { if((error as { code?: string })?.code!=="auth/user-not-found") throw error; }
  return deleteUserAccount(userId);
}

/** The token-based operator path and scheduled expiry share this exact flow. */
export async function rejectSignup(userId:string,tokenDigest:string|null=null) {
  const client=await getPool().connect();
  let locked=false;
  const auditId=deletionAuditId(userId);
  try {
    locked=(await client.query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked",["signup-rejection:"+userId])).rows[0]?.locked===true;
    if(!locked) return null;
    // This UPDATE competes atomically with approval: whichever wins makes the
    // other predicate false. Never act on an earlier, non-locking approval read.
    const profile=await queryOne(REJECTION_CLAIM_SQL,[userId,tokenDigest]);
    if(!profile) return null;
    let firebaseUser;
    try { firebaseUser=await getAuth().getUser(userId); }
    catch(error:unknown) { if((error as { code?: string })?.code!=="auth/user-not-found") throw error; }
    if(firebaseUser) {
      await getAuth().updateUser(userId,{disabled:true});
      await getAuth().revokeRefreshTokens(userId);
    }
    let mailUnavailable = false;
    let emailSent=!!profile.rejection_email_sent_at;
    // Do not email an unverified address supplied by a stranger.
    if(!emailSent && firebaseUser?.emailVerified && firebaseUser.email) {
      const key=await signupMailKey();
      if (!key) {
        mailUnavailable = true;
        noticeMissingSignupMail();
      } else {
        const response=await fetch("https://api.resend.com/emails",{
          method:"POST",signal:AbortSignal.timeout(15000),
          headers:{Authorization:`Bearer ${key}`,"Content-Type":"application/json","Idempotency-Key":`signup-rejection-${auditId}`},
          body:JSON.stringify({from:"GoodBrief <accounts@example.com>",to:[firebaseUser.email],subject:"Your GoodBrief signup",
            html:`<p>Hi ${escapeHtml(profile.display_name||"there")},</p><p>Thank you for your interest in GoodBrief. GoodBrief is currently a private tool for personal use and is not accepting external accounts, so we're unable to approve your signup.</p><p>No access was granted.</p><p>Best,<br>GoodBrief</p>`}),
        });
        if(!response.ok) throw new Error(`Rejection email returned ${response.status}`);
        await query("UPDATE profiles SET rejection_email_sent_at=NOW() WHERE user_id=$1 AND approved=false",[userId]);
        emailSent=true;
      }
    }
    await purgeRejectedSignup(userId);
    await logError({source:"api",functionName:"audit-deny-user-complete",level:"warn",
      message:`Signup rejected and erased (${auditId})`,details:{audit_id:auditId,automatic:tokenDigest===null,rejection_email_sent:emailSent,account_deleted:true}});
    return {displayName:profile.display_name,emailSent,...(mailUnavailable && {mailUnavailable:true})};
  } catch(error:unknown) {
    await logError({source:"api",functionName:"audit-deny-user-purge-failed",level:"error",
      message:`Signup rejection needs retry (${auditId})`,details:{audit_id:auditId,automatic:tokenDigest===null}});
    throw error;
  } finally {
    let discard=false;
    if(locked) try {await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))",["signup-rejection:"+userId]);} catch {discard=true;}
    client.release(discard);
  }
}

export async function rejectExpiredSignups() {
  const pending=await queryRows(`SELECT user_id FROM profiles WHERE approved=false
    AND (created_at<=NOW()-INTERVAL '24 hours' OR signup_rejected_at IS NOT NULL)
    ORDER BY created_at,user_id LIMIT 50`);
  const result={checked:pending.length,deleted:0,skipped:0,failed:0};
  for(const row of pending) {
    try {if(await rejectSignup(row.user_id)) result.deleted++; else result.skipped++;}
    catch {result.failed++;}
  }
  return result;
}
