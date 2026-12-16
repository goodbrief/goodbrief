import { pathToFileURL } from 'node:url';
import { queryOne, getPool } from '../lib/db.js';
import { digestsRoutes } from '../routes/digests.js';
import { getSecret } from '../lib/secrets.js';
import { withInternalUserRequest } from '../lib/internalUserRequest.js';
import { isRecapJob } from '../lib/recapJobs.js';
import { audioJobKey } from '../recapAudio/episodes.js';

export async function runRecapJob() {
  const user=process.env.RECAP_JOB_USER||'',type=process.env.RECAP_JOB_TYPE||'',token=process.env.RECAP_JOB_TOKEN||'';
  const approvedStart=process.env.RECAP_JOB_APPROVED_START==='true'&&!token;
  if(!isRecapJob()||!/^[a-zA-Z0-9_-]{1,128}$/.test(user)||!/^[a-zA-Z0-9_-]{1,100}$/.test(type)||(!approvedStart&&!/^[a-f0-9-]{36}$/.test(token))) {
    throw new Error('Valid queued recap execution required');
  }
  const saved=approvedStart?await queryOne(`SELECT approved FROM profiles WHERE user_id=$1 AND approved=true`,[user]):await queryOne(`SELECT recap_generation_state->$2->'jobRequest' AS request FROM profiles
    WHERE user_id=$1 AND approved=true AND recap_generation_state->$2->>'token'=$3
      AND recap_generation_state->$2->>'dispatch'='queued' AND (recap_generation_state->$2->>'until')::timestamptz>now()`,[user,type,token]);
  if(!saved||(approvedStart?saved.approved!==true:!saved.request)) {console.log('recap_job_skipped: no live owned queued lease');return;}
  if (!approvedStart && saved.request?.jobKind === 'audio') {
    const { digestId, kind, audioLease } = saved.request as { digestId?: unknown; kind?: unknown; audioLease?: unknown };
    if (
      typeof digestId !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(digestId) ||
      kind !== 'discussion' ||
      typeof audioLease !== 'string' ||
      !audioLease.trim() ||
      type !== audioJobKey(digestId, kind)
    ) {
      throw new Error('Invalid queued recap audio request');
    }
    const request = new Request(`http://recap-job/${encodeURIComponent(digestId)}/generate-audio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, workerToken: token, workerLease: audioLease }),
    });
    const response = await withInternalUserRequest(user, request, async () => await digestsRoutes.fetch(request));
    const outcome = await response.json().catch(() => ({}));
    console.log(JSON.stringify({ event: 'recap_job_finished', jobKind: 'audio', kind, httpStatus: response.status, ready: outcome?.ready === true }));
    if (!response.ok) throw new Error('Recap audio execution did not complete; inspect stored diagnostics');
    return;
  }
  const {automatic,generationAt,...body}=approvedStart?
    {automatic:true,generationAt:new Date().toISOString(),scheduled:true,retryFailed:true}:saved.request;
  if(typeof automatic!=='boolean'||typeof generationAt!=='string'||!Number.isFinite(Date.parse(generationAt)))throw new Error('Invalid queued recap request');
  const request=new Request('http://recap-job/generate',{method:'POST',headers:{'Content-Type':'application/json',
    ...(automatic?{Authorization:`Bearer ${await getSecret('CRON_SECRET')}`}:{})},body:JSON.stringify({...body,userId:user,digestType:type,
      ...(token?{workerToken:token}:{}),workerGenerationAt:generationAt})});
  const response=automatic?await digestsRoutes.fetch(request):await withInternalUserRequest(user,request,async()=>await digestsRoutes.fetch(request));
  const result=await response.json();
  const outcomes=(result.results||[]).map((row)=>({status:row.status,digestType:row.digestType,isTest:row.isTest}));
  console.log(JSON.stringify({event:'recap_job_finished',httpStatus:response.status,outcomes}));
  if(!response.ok||outcomes.some((row)=>row.status==='error'))throw new Error('Recap execution did not complete; inspect stored diagnostics');
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runRecapJob().then(async()=>{await getPool().end();process.exit(0);}).catch(async()=>{
    console.error('recap_job_failed: inspect owned processing diagnostics; no automatic execution retry');
    await getPool().end().catch(()=>{});process.exit(1);
  });
}
