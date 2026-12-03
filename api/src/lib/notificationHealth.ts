/** Shared dashboard/worker evidence. Counts only; never exports user content. */
export const NOTIFICATION_BACKLOG_SQL=`SELECT count(*)::int AS blocked
 FROM error_logs WHERE created_at>now()-interval '36 hours'
 AND function_name IN ('admin-action-notification','processing-failure-notification')
 AND alert_sent_at IS NULL
 AND (details->>'delivery' IN ('uncertain','expired') OR
   (details->>'delivery'='pending' AND created_at<now()-interval '3 hours'))`;
