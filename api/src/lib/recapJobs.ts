import { cloudRegion, recapJobName } from "./cloudResources.js";
import { requiredEnv } from "./deploymentEnv.js";
import { GoogleAuth } from "google-auth-library";
import type { RecapLease } from "./recapGeneration.js";

export const isRecapJob=()=>process.env.CLOUD_RUN_JOB===recapJobName();
const auth=new GoogleAuth({scopes:['https://www.googleapis.com/auth/cloud-platform']});
/** IAM-scoped delivery only. No prompts, settings or credentials in execution
 * overrides. The private DB lease is still the single authority for paid work. */
export async function dispatchRecapJob(lease:RecapLease):Promise<boolean> {
  try {
    const resource=`projects/${requiredEnv("GCP_PROJECT")}/locations/${cloudRegion()}/jobs/${recapJobName()}`;
    const client=await auth.getClient();
    await client.request({url:`https://run.googleapis.com/v2/${resource}:run`,method:'POST',timeout:30_000,retry:false,
      data:{overrides:{containerOverrides:[{env:[
        {name:'RECAP_JOB_USER',value:lease.userId},{name:'RECAP_JOB_TYPE',value:lease.type},{name:'RECAP_JOB_TOKEN',value:lease.token},
      ]}]}}});
    return true;
  }catch{
    // Submission may already have been accepted. Keep the queued fence; neither
    // this caller nor the hourly tick blindly submits a second execution.
    return false;
  }
}
