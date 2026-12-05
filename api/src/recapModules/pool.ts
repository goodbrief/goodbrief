import { getPool } from "../lib/db.js";
import { recordArticleGuard } from "../adapterEngine/persistence.js";
import { type ModuleInput, type PoolItem } from "./types.js";
import { recordPaths } from "./predicate.js";

export async function extraCandidates(uid:string,start:Date,end:Date,modules:ModuleInput[]):Promise<PoolItem[]> {
  const active=modules.filter(m=>m.enabled!==false);
  const need=(type:"adapter_record"|"attachment")=>active.some(m=>m.inputs?.record_types?.includes(type));
  const params=[uid,start,end];
  const feedColumns="f.id AS feed_id,f.title AS feed_title,f.url AS feed_url,f.feed_type,f.include_in_recaps,f.recap_signal_only,f.recap_prompt,f.recap_priority,f.recap_placement";
  if(!need("adapter_record")&&!need("attachment"))return [];
  const db=getPool();
  const out:PoolItem[]=[];
  if (need("adapter_record")) {
    const projection=recordPaths.filter(p=>!p.includes(".")).map(p=>"'"+p+"',r.fields->'"+p+"'").join(",");
    const rows=await db.query<PoolItem>(`SELECT r.id,'adapter_record' AS record_type,r.article_id AS parent_article_id,
      left(r.fields->>'title',500) AS title,left(r.fields->>'description',8192) AS excerpt,r.fields->>'$canonicalUrl' AS url,
      jsonb_strip_nulls(jsonb_build_object(${projection},'media',jsonb_build_object('url',r.fields#>'{media,url}','images',r.fields#>'{media,images}'))) AS record,
      r.observed_at AS published_at,r.observed_at AS saved_at,${feedColumns}
      FROM adapter_records r JOIN feeds f ON f.id=r.feed_id AND f.user_id=r.user_id
      JOIN feed_adapter_bindings b ON b.id=r.binding_id AND b.user_id=r.user_id AND b.feed_id=r.feed_id
      WHERE r.user_id=$1 AND r.observed_at >= $2 AND r.observed_at < $3 AND f.include_in_recaps IS NOT FALSE AND ${recordArticleGuard}
      ORDER BY r.observed_at DESC,r.id LIMIT 1000`,params);
    out.push(...rows.rows);
  }
  if (need("attachment")) {
    const rows=await db.query<PoolItem>(`SELECT t.id,'attachment' AS record_type,a.id AS parent_article_id,t.file_name AS title,
      left(t.extracted_text,16000) AS excerpt,a.url,t.created_at AS published_at,t.created_at AS saved_at,${feedColumns}
      FROM article_attachments t JOIN articles a ON a.id=t.article_id AND a.user_id=t.user_id
      JOIN feeds f ON f.id=a.feed_id AND f.user_id=a.user_id
      WHERE t.user_id=$1 AND t.created_at >= $2 AND t.created_at < $3 AND f.include_in_recaps IS NOT FALSE
      ORDER BY t.created_at DESC,t.id LIMIT 1000`,params);
    out.push(...rows.rows);
  }
  return out;
}
