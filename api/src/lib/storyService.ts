import { userTimeZone } from "./scheduleTimeZone.js";
import { scheduleTimeZone } from "./cloudResources.js";
import { getPool } from './db.js';
import {safeDiagnostics} from './processingDiagnostics.js';
import { queryRows } from './boundedReadDb.js';
import { storyPolicy, storySchedule, UUID } from './storyPolicy.js';
import {allocateStorySchedule} from './storyAutoSchedule.js';
import { validateDatasetCollection, validateDataset, metricDatasets } from './metricDatasets.js';

export function setupMessages(value:unknown):{role:'user'|'assistant';content:string}[] {
  if(!Array.isArray(value)||value.length>12||value.some(m=>!m||!['user','assistant'].includes(m.role)||typeof m.content!=='string'||m.content.length>10000||m.content.includes('\0')))throw new Error('Invalid setup conversation');
  return value.map(m=>({role:m.role,content:m.content}));
}

/** All UI/MCP configuration writes share validation, owner locks and versioning. */
export async function saveStory(userId: string, input: Record<string, unknown>, id?: string, preview=false, conversation:unknown=[]) {
  if (id && !UUID.test(id)) throw new Error('Invalid story ID');
  const messages=setupMessages(conversation);
  if(id&&messages.length)throw new Error('Setup conversation is only accepted on creation');
  const allowed = ['name','description','icon','story_type','auto_enrich_schedule','metric_config','research_config','summary','archived'];
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='10s'");
    // Acquire before any story row lock: concurrent creates/edits cannot choose
    // the same empty slot or deadlock in opposite row/advisory-lock order.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('story-schedule:' || $1,0))",[userId]);
    const old = id ? (await client.query('SELECT * FROM stories WHERE id=$1 AND user_id=$2 FOR UPDATE',[id,userId])).rows[0] : null;
    if (id && !old) throw new Error('Story not found');
    for (const key of Object.keys(input)) if (!allowed.includes(key) && key!=='expected_version') throw new Error(`Unknown story field: ${key}`);
    if (input.expected_version !== undefined && input.expected_version !== old?.config_version) throw new Error('Story changed; reload before saving');
    const data = {...old,...input};
    if(input.research_config!==undefined && (!input.research_config||typeof input.research_config!=='object'||Array.isArray(input.research_config)))throw new Error('Invalid research_config');
    for (const [field,max] of Object.entries({name:200,description:10000,icon:32,summary:100000})) {
      if (data[field] != null && (typeof data[field]!=='string' || data[field].length>max || data[field].includes('\0'))) throw new Error(`Invalid ${field}`);
    }
    if (!data.name?.trim()) throw new Error('name is required');
    if (data.archived !== undefined && typeof data.archived!=='boolean') throw new Error('archived must be boolean');
    if (!['narrative','chat','data'].includes(data.story_type || 'narrative')) throw new Error('Invalid story type');
    if(input.metric_config!==undefined&&input.metric_config!==null){
      if(typeof input.metric_config!=='object'||Array.isArray(input.metric_config)||JSON.stringify(input.metric_config).length>100000)throw new Error('Invalid chart configuration');
      for(const d of metricDatasets(input.metric_config as Record<string, unknown>)){
        const error=validateDataset({title:data.name,dataSource:'grounded_search',...d});
        if(error)throw new Error(error);
        const previous=old?.metric_config&&metricDatasets(old.metric_config).find(x=>x.key===d.key);
        if(previous&&previous.unit!==d.unit){
          const points=await client.query('SELECT 1 FROM story_metric_values WHERE story_id=$1 AND user_id=$2 AND dataset_key=$3 LIMIT 1',[id,userId,d.key]);
          if(points.rowCount)throw new Error('This chart has observations. Create a separate chart for a different unit.');
        }
      }
    }
    const datasetError = validateDatasetCollection(data.metric_config);
    if (datasetError) throw new Error(datasetError);
    const policy = storyPolicy(input.research_config === undefined ? old?.research_config : {...old?.research_config,...input.research_config as Record<string, unknown>});
    for (const [table,ids] of [['feeds',policy.feed_ids],['tags',policy.tag_ids]] as const) {
      if (ids.length && (await client.query(`SELECT id FROM ${table} WHERE user_id=$1 AND id=ANY($2::uuid[])`,[userId,ids])).rowCount!==ids.length) throw new Error('Source/tag not found');
    }
    // Validate common schedule fields even when retaining richer legacy metric fields.
    const preferences = data.auto_enrich_schedule && (await client.query(
      "SELECT preferences->>'time_zone' AS time_zone FROM profiles WHERE user_id=$1", [userId])).rows[0];
    const normalizedSchedule=storySchedule(data.auto_enrich_schedule, userTimeZone(preferences, scheduleTimeZone));
    // Existing metric schedules retain their richer adapter schedule contract.
    const peers=normalizedSchedule?.mode==='auto' ? (await client.query(
      'SELECT auto_enrich_schedule FROM stories WHERE user_id=$1 AND archived=false AND auto_enrich_schedule IS NOT NULL AND ($2::uuid IS NULL OR id<>$2)',[userId,id||null])).rows : [];
    const schedule = normalizedSchedule?.mode==='auto'
      ? allocateStorySchedule(normalizedSchedule,peers.map(r=>r.auto_enrich_schedule),`${userId}:${id||data.name}`,old?.auto_enrich_schedule)
      : data.story_type==='data' ? data.auto_enrich_schedule ?? null : normalizedSchedule;
    const scheduleText = schedule == null ? null : typeof schedule==='string' ? schedule : JSON.stringify(schedule);
    const values = [data.name.trim(),data.description || '',data.icon || '📖',data.story_type || 'narrative',scheduleText,
      data.metric_config ? JSON.stringify(data.metric_config) : null,JSON.stringify(policy),data.summary || '',data.archived ?? false];
    const row = id ? (await client.query(`UPDATE stories SET name=$1,description=$2,icon=$3,story_type=$4,auto_enrich_schedule=$5,
      metric_config=$6,research_config=$7,summary=$8,archived=$9,
      schedule_start_at=CASE WHEN auto_enrich_schedule IS DISTINCT FROM $5 THEN now() ELSE schedule_start_at END,
      config_version=config_version+1,updated_at=now()
      WHERE id=$10 AND user_id=$11 RETURNING *`,[...values,id,userId])).rows[0]
      : (await client.query(`INSERT INTO stories(name,description,icon,story_type,auto_enrich_schedule,metric_config,research_config,summary,archived,user_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,[...values,userId])).rows[0];
    await client.query(`INSERT INTO story_config_history(story_id,user_id,version,configuration) VALUES($1,$2,$3,$4)`,
      [row.id,userId,row.config_version,JSON.stringify({name:row.name,description:row.description,research_config:policy,auto_enrich_schedule:scheduleText,metric_config:row.metric_config})]);
    for(const [i,message] of messages.entries())await client.query(
      "INSERT INTO story_chat_messages(story_id,user_id,role,content,created_at) VALUES($1,$2,$3,$4,now()+$5::int*interval '1 microsecond')",
      [row.id,userId,message.role,message.content,i]);
    await client.query("UPDATE story_runs SET status='cancelled',finished_at=now(),retry_at=NULL,lease_until=NULL,checkpoint='{}' WHERE story_id=$1 AND user_id=$2 AND config_version<>$3 AND (status IN ('queued','running') OR (status='error' AND retry_at IS NOT NULL))",[row.id,userId,row.config_version]);
    if (row.update_feed_id) await client.query(`UPDATE feeds SET title=$1,exclude_from_all=$2,include_in_recaps=$3 WHERE id=$4 AND user_id=$5`,
      [row.name,!policy.show_in_all,policy.include_in_recaps,row.update_feed_id,userId]);
    await client.query(preview?'ROLLBACK':'COMMIT');
    return row;
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}

export async function listStoryRuns(userId: string, storyId?: string, before?: string, limit=30, publishedOnly=false) {
  if (storyId && !UUID.test(storyId)) throw new Error('Invalid story ID');
  let cursor:{at:string;id:string;scope:string}|null=null;
  const scope=JSON.stringify([userId,storyId||null,publishedOnly]);
  if(before){
    try {cursor=JSON.parse(Buffer.from(before,'base64url').toString('utf8'));}catch{throw new Error('Invalid cursor');}
    if(!cursor||cursor.scope!==scope||typeof cursor.at!=='string'||!Number.isFinite(Date.parse(cursor.at))||!UUID.test(cursor.id))throw new Error('Invalid cursor');
  }
  const size=Math.min(100,Math.max(1,Number.isFinite(limit)?Math.floor(limit):30));
  const rows = await queryRows<{ id: string; story_id: string; status: string; article_id: string | null; cursor_time: string; result: Record<string, unknown> & { diagnostics?: Parameters<typeof safeDiagnostics>[0] } }>(`SELECT r.id,r.story_id,s.name AS story_name,r.trigger,r.status,r.attempt,r.created_at,
    r.created_at::text AS cursor_time,r.started_at,r.finished_at,r.article_id,
    jsonb_build_object('title',r.result->'title','reason',r.result->'reason','calls',r.result->'calls','searches',r.result->'searches','coverage',r.result->'coverage','stage',r.result->'stage','elapsed_seconds',r.result->'elapsed_seconds','model',r.result->'model','diagnostics',r.result->'diagnostics','mode',r.result->'mode','dataset_key',r.result->'dataset_key','trackers',r.result->'trackers') AS result,
    r.error_code,r.retry_at,r.config_version
    FROM story_runs r JOIN stories s ON s.id=r.story_id AND s.user_id=$1
    WHERE r.user_id=$1 AND ($2::uuid IS NULL OR r.story_id=$2)
    AND ($3::timestamptz IS NULL OR (r.created_at,r.id)<($3::timestamptz,$4::uuid))
    AND (NOT $6::boolean OR r.article_id IS NOT NULL)
    ORDER BY r.created_at DESC,r.id DESC LIMIT $5`,[userId,storyId || null,cursor?.at||null,cursor?.id||null,size+1,publishedOnly]);
  const hasMore=rows.length>size,page=rows.slice(0,size),last=page.at(-1);
  return {runs:page.map(({cursor_time,...r})=>({...r,result:{...r.result,diagnostics:safeDiagnostics(r.result?.diagnostics)}})),next_before:hasMore?Buffer.from(JSON.stringify({at:last.cursor_time,id:last.id,scope})).toString('base64url'):null};
}
