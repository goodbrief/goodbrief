import { Hono } from 'hono';
import { requireAuth, requireScheduler } from '../middleware/auth.js';
import { query, queryOne } from '../lib/db.js';
import { applyHealthDecision, healthSnapshot, saveHealthSettings, validateHealthDecisions, probeSource, canProbe } from '../lib/sourceHealth.js';
import { runSourceHealthMaintenance } from '../lib/sourceHealthMaintenance.js';
export const sourceHealthRoutes=new Hono();
sourceHealthRoutes.post('/maintenance',requireScheduler,async c=>c.json(await runSourceHealthMaintenance()));
sourceHealthRoutes.use('*',requireAuth,async(c,next)=>{c.header('Cache-Control','no-store');await next();});
sourceHealthRoutes.get('/',async c=>{
 const days=Number(c.req.query('days')||90); if(![7,30,90].includes(days))return c.json({error:'Choose 7, 30 or 90 days'},400);
 return c.json(await healthSnapshot(c.get('userId'),days));
});
sourceHealthRoutes.patch('/settings',async c=>{
 const b=await c.req.json().catch(()=>null);if(!b||!['weekly','monthly','quarterly'].includes(b.cadence)||(b.auto_apply!==undefined && typeof b.auto_apply!=='boolean'))return c.json({error:'Invalid review settings'},400);
 return c.json(await saveHealthSettings(c.get('userId'),b,b.auto_apply===undefined));
});
sourceHealthRoutes.post('/decisions',async c=>{
 const b=await c.req.json().catch(()=>null);
 let decisions;try{decisions=validateHealthDecisions(b);}catch(e){return c.json({error:(e as Error).message},400);}
 const results=[];for(const d of decisions)results.push(await applyHealthDecision(c.get('userId'),d));
 return c.json({results});
});
sourceHealthRoutes.post('/check/:id',async c=>{
 const user=c.get('userId'),id=c.req.param('id');if(!/^[a-f0-9-]{36}$/i.test(id))return c.json({error:'Invalid source'},400);
 const feed=await queryOne(`SELECT id,feed_type,feed_subtype,url,extraction_config FROM feeds WHERE id=$1 AND user_id=$2`,[id,user]);if(!feed)return c.json({error:'Not found'},404);
 if(!canProbe(feed))return c.json({error:'This source has no supported free availability check. Review its saved status or open source settings.'},422);
 await query(`INSERT INTO source_health_work(user_id,work_key,kind,target_id) VALUES($1,'sync:'||$2::text,'feed',$2::uuid) ON CONFLICT DO NOTHING`,[user,id]);
 return c.json({result:await probeSource(user,id)});
});
