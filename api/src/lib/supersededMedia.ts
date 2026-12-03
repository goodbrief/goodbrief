import {query} from './db.js';

// Retire only obsolete automatic retry clocks, not the item or its failure
// history. Manual processing remains available through the article. The
// owner/feed/type boundaries match the existing latest-only workers.
export const SUPERSEDED_MEDIA_SQL=`UPDATE source_health_work h
 SET state='suspended',reason='superseded',next_retry_at=NULL,suspended_at=coalesce(h.suspended_at,now()),
 version=h.version+1,updated_at=now()
 FROM articles a,feeds f
 WHERE h.kind IN ('youtube','podcast') AND h.state='retrying'
 AND a.id=h.target_id AND a.user_id=h.user_id AND a.content_source=h.kind
 AND f.id=a.feed_id AND f.user_id=h.user_id
 AND EXISTS(SELECT 1 FROM articles newer WHERE newer.user_id=a.user_id AND newer.feed_id=a.feed_id
  AND newer.content_source=h.kind
  AND(h.kind<>'youtube' OR lower(btrim(newer.title)) NOT IN('private video','deleted video','unavailable video'))
  AND (newer.published_at,newer.id)>(a.published_at,a.id))`;

export async function retireSupersededMedia() {
  return (await query(SUPERSEDED_MEDIA_SQL)).rowCount;
}
