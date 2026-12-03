import type { MetricDataset } from "./metricDatasets.js";
import {getPool} from './db.js';
import {metricDataset} from './metricDatasets.js';

interface ObservationInput extends Record<string, unknown> {
  value?: number;
  url?: string;
  title?: string;
  recorded_at?: string;
  source_url?: string;
  source_label?: string;
  observation_status?: string;
  notes?: string;
  dimension?: string;
  dataset_key?: string;
  replace_existing_id?: string;
  expected_revision?: number;
}

/** Policy is explicit for new charts; preserve legacy finalized-only definitions. */
export function finalOnly(config:MetricDataset):boolean {
  if(config?.observationPolicy)return config.observationPolicy==='final_only';
  return config?.observationPolicy==='final_only'||/\b(?:only finalized|finalized published|finalized (?:figures|data)|not preliminary)\b/i.test(config?.definition||'');
}
export function preliminarySource(source:ObservationInput):boolean {
  return /\b(?:preliminary|provisional|forecast|projection|estimate)\b/i.test(`${source?.url||source?.source_url||''} ${source?.title||source?.source_label||''}`);
}
export function observationEligibility(config:MetricDataset,point:ObservationInput) {
  const excluded=finalOnly(config)&&(preliminarySource(point)||['preliminary','forecast'].includes(point?.observation_status));
  return {eligible_for_chart:!excluded,observation_warning:excluded?'Preliminary or projected source; excluded by this chart’s finalized-only policy.':preliminarySource(point)||point?.observation_status==='preliminary'?'Preliminary observation; this chart’s policy allows reported figures.':null};
}
export function validateObservation(config:MetricDataset,input:ObservationInput) {
  for(const [key,max] of [['source_label',500],['source_url',4000],['notes',5000],['dimension',100]] as const)if(input[key]!=null&&(typeof input[key]!=='string'||input[key].length>max))throw new Error('Invalid observation field');
  if(input.observation_status!==undefined&&!['final','preliminary','unknown'].includes(input.observation_status))throw new Error('Invalid observation status');
  if(typeof input.value!=='number'||!Number.isFinite(input.value))throw new Error('value must be finite');
  if(config.valueType==='percentage'&&(input.value<0||input.value>100))throw new Error('Percentage must be between 0 and 100');
  const date=typeof input.recorded_at==='string'?input.recorded_at.slice(0,10):'';
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(input.recorded_at))||new Date(`${date}T00:00:00Z`).toISOString().slice(0,10)!==date)throw new Error('A real observation date is required');
  if(Date.parse(date)>Date.now()+86400000)throw new Error('Future observations are not supported');
  const dimensions=config.dimensions||[],dimension=input.dimension||null;
  if(dimensions.length?!dimensions.includes(dimension):dimension!==null)throw new Error('Dimension must match this chart’s configured series');
  if(input.source_url){try{const u=new URL(input.source_url);if(!['https:','http:'].includes(u.protocol)||u.username||u.password)throw new Error();}catch{throw new Error('Invalid source URL');}}
  if(!input.source_label?.trim()&&!input.source_url)throw new Error('Source evidence is required');
  if(finalOnly(config)&&(preliminarySource(input)||input.observation_status!=='final'))throw new Error('This chart requires a finalized observation, not preliminary or unverified data');
  return {...input,dimension,recorded_at:`${date}T00:00:00.000Z`};
}

/** UI and MCP imports share ownership/config locking and one observation/day.
 * Same-value retries are no-ops. Conflicting corrections require explicit review;
 * never overwrite history because an agent retried a request. No network/AI. */
export async function saveMetricObservation(userId:string,storyId:string,input:ObservationInput,worker?:{runId:string;lease:string;configVersion:number}) {
  const client=await getPool().connect();
  try {
    await client.query('BEGIN');await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='10s'");
    const story=(await client.query('SELECT metric_config,config_version FROM stories WHERE id=$1 AND user_id=$2 FOR UPDATE',[storyId,userId])).rows[0];
    const key=input.dataset_key||'main',config=story&&metricDataset(story.metric_config,key);
    if(!config)throw new Error('Story or dataset not found');
    if(worker){
      const active=await client.query("SELECT 1 FROM story_runs WHERE id=$1 AND story_id=$2 AND user_id=$3 AND lease_token=$4 AND status='running' AND lease_until>now() AND config_version=$5",[worker.runId,storyId,userId,worker.lease,worker.configVersion]);
      if(story.config_version!==worker.configVersion||!active.rowCount)throw new Error('Story execution lease lost');
    }
    const point=validateObservation(config,input);
    const old=(await client.query(`SELECT * FROM story_metric_values WHERE story_id=$1 AND user_id=$2 AND dataset_key=$3
      AND dimension IS NOT DISTINCT FROM $4 AND recorded_at >= $5::timestamptz AND recorded_at < $5::timestamptz+interval '1 day'
      ORDER BY created_at,id LIMIT 1`,[storyId,userId,key,point.dimension,point.recorded_at])).rows[0];
    if(old){
      const history=old.revision_history||[];
      const correction=worker?!observationEligibility(config,old).eligible_for_chart:input.replace_existing_id!==undefined;
      if(correction){
        if(!worker&&(input.replace_existing_id!==old.id||input.expected_revision!==history.length)){
          const same=Number(old.value)===point.value&&old.source_url===(point.source_url||null)&&old.source_label===(point.source_label||null)&&old.notes===(point.notes||null)&&old.observation_status===(point.observation_status||'unknown');
          if(input.replace_existing_id===old.id&&Number.isInteger(input.expected_revision)&&input.expected_revision>=0&&history.length===input.expected_revision+1&&same){await client.query('COMMIT');return {metric:old,status:'duplicate' as const};}
          throw new Error('Observation changed; reload before correcting it');
        }
        if(history.length>=50)throw new Error('Observation revision history limit reached; manual review required');
        const snapshot={value:old.value,source_label:old.source_label,source_url:old.source_url,notes:old.notes,observation_status:old.observation_status,corrected_at:new Date().toISOString()};
        const row=(await client.query(`UPDATE story_metric_values SET value=$2,source_label=$3,source_url=$4,notes=$5,observation_status=$6,
          revision_history=revision_history||$7::jsonb,is_ai_sourced=$8 WHERE id=$1 RETURNING *`,
          [old.id,point.value,point.source_label||null,point.source_url||null,point.notes||null,point.observation_status||'unknown',JSON.stringify([snapshot]),!!worker])).rows[0];
        await client.query('COMMIT');return {metric:row,status:'corrected' as const};
      }
      if(Number(old.value)!==point.value)throw new Error('An observation already exists for this series and period with a different value. Review the existing point before correcting it.');
      await client.query('COMMIT');return {metric:old,status:'duplicate' as const};
    }
    if(input.replace_existing_id!==undefined)throw new Error('Observation changed; reload before correcting it');
    const row=(await client.query(`INSERT INTO story_metric_values(story_id,user_id,dataset_key,value,recorded_at,source_label,source_url,notes,is_ai_sourced,dimension,observation_status)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,[storyId,userId,key,point.value,point.recorded_at,point.source_label||null,point.source_url||null,point.notes||null,!!worker,point.dimension,point.observation_status||'unknown'])).rows[0];
    await client.query('COMMIT');return {metric:row,status:'created' as const};
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
