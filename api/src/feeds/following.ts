/** One persisted switch for source ingestion, independent of visibility/recaps.
 * Explicit one-off user actions remain available; already-running work may finish. */
export function isSourceStopped(feed: { extraction_config?: Record<string, unknown> | null }): boolean {
  return feed.extraction_config?.paused === true;
}

/** Stopping must remain possible even after a provider key was removed. */
export function isFollowingOnlyPatch(patch: Record<string, unknown>): boolean {
  return Object.keys(patch).length === 1 && typeof patch.paused === "boolean";
}

/** These local housekeeping choices require no provider credentials. */
export function isLocalSourcePolicyPatch(patch:Record<string,unknown>):boolean {
 return Object.keys(patch).length>0&&Object.keys(patch).every(k=>k==='paused'||k==='expected_interval_days');
}
export function validExpectedInterval(patch:Record<string,unknown>):boolean {
 const value=patch.expected_interval_days;
 return value===undefined||value===null||(typeof value==='number'&&Number.isInteger(value)&&value>=1&&value<=730);
}
