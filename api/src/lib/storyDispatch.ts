import { cloudRegion, storyTasksQueue } from "./cloudResources.js";
import { requiredEnv } from "./deploymentEnv.js";
import { GoogleAuth } from 'google-auth-library';
import { getSecret } from './secrets.js';
import { UUID } from './storyPolicy.js';
import { STORY_TASK_DEADLINE_SECONDS } from './storyExecution.js';

// Delivery only: PostgreSQL remains the authority for ownership, leases, retries
// and publication. A worker holds an HTTP request open for its entire execution.
const auth = new GoogleAuth({scopes:['https://www.googleapis.com/auth/cloud-tasks']});
export const STORY_DELIVERY_VERSION = 2;

export function needsStoryDeliveryUpgrade(run:{status:string;attempt:number;lease_until?:Date|string|null},version:unknown,now=Date.now()):boolean {
  if(version===STORY_DELIVERY_VERSION||run.attempt>=3)return false;
  return run.status==='queued'||run.status==='error'||run.status==='running'&&!!run.lease_until&&new Date(run.lease_until).getTime()<now;
}

export async function dispatchStoryRun(runId:string, attempt=0, retryAt?:Date|string) {
  if(!UUID.test(runId)||!Number.isInteger(attempt)||attempt<0||attempt>3)throw new Error('Invalid story delivery');
  const scheduled=retryAt ? new Date(retryAt) : null;
  if(scheduled&&!Number.isFinite(scheduled.getTime()))throw new Error('Invalid story delivery time');
  const secret=await getSecret('CRON_SECRET');
  if(!secret)throw new Error('Story worker authentication unavailable');
  try {
    const project = requiredEnv("GCP_PROJECT");
    const parent = `projects/${project}/locations/${cloudRegion()}/queues/${storyTasksQueue()}`;
    const target = requiredEnv("CLOUD_RUN_API_URL") + "/api/stories/worker";
    const client=await auth.getClient();
    await client.request({
      url:`https://cloudtasks.googleapis.com/v2/${parent}/tasks`,
      method:'POST',timeout:15000,
      data:{task:{
        name:`${parent}/tasks/${runId}-v${STORY_DELIVERY_VERSION}-${attempt}-${scheduled?scheduled.getTime():Math.floor(Date.now()/3600000)}`,
        ...(scheduled?{scheduleTime:scheduled.toISOString()}:{}),
        dispatchDeadline:`${STORY_TASK_DEADLINE_SECONDS}s`,
        httpRequest:{url:target,httpMethod:'POST',
          headers:{'Content-Type':'application/json',Authorization:`Bearer ${secret}`},
          body:Buffer.from(JSON.stringify({run_id:runId,delivery_version:STORY_DELIVERY_VERSION})).toString('base64'),
        },
      }},
    });
  } catch(error:unknown) {
    if((error as { response?: { status?: number } })?.response?.status===409)return; // same immutable delivery already exists
    // Google client errors contain the full request headers: never log/rethrow them.
    throw new Error('Story queued, but worker delivery is delayed. The scheduler will recover it.');
  }
}
