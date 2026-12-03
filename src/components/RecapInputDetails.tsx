export interface RecapInputCoverage {
  model: string;
  measurement: string;
  input_tokens_before: number;
  input_tokens_after: number;
  budget_tokens: number;
  source_count: number;
  condensed_count: number;
  excluded_count: number;
  sources: { ref: number; article_id: string; original_chars: number; provided_chars: number; treatment: string }[];
  selection?: { normal_pool_limit_reached?: boolean; signal_pool_limit_reached?: boolean; regular_cap_reached?: boolean };
}

/** Observability, not a claim the model covered every source in its output. */
export function RecapInputDetails({ coverage, refs, onOpenArticle }: {
  coverage?: RecapInputCoverage;
  refs: { ref: number; title: string; articleId?: string }[];
  onOpenArticle?: (id: string) => void;
}) {
  if (!coverage || !Array.isArray(coverage.sources)) return null;
  const condensed = coverage.sources.filter(s => s.treatment === "condensed");
  const poolLimit = coverage.selection && [coverage.selection.normal_pool_limit_reached,
    coverage.selection.signal_pool_limit_reached, coverage.selection.regular_cap_reached].some(Boolean);
  return <details className="text-xs text-muted-foreground border-t border-border pt-2">
    <summary className="cursor-pointer hover:text-foreground">
      Input coverage · {coverage.source_count} sources · {coverage.condensed_count ? `${coverage.condensed_count} condensed` : "complete texts supplied"}
    </summary>
    <div className="space-y-2 pt-2">
      <p>{coverage.model} · {coverage.input_tokens_after.toLocaleString()} / {coverage.budget_tokens.toLocaleString()} input-budget tokens
        {coverage.measurement !== "provider" ? " (conservative estimate)" : " (provider-counted)"}.</p>
      <p>{coverage.source_count - coverage.condensed_count} complete texts or saved briefs; {coverage.condensed_count} condensed; {coverage.excluded_count} excluded by input sizing.
        This describes input supplied, not guaranteed editorial coverage. Existing source and relevance filters still apply.</p>
      {poolLimit && <p className="text-amber-600 dark:text-amber-400">A candidate-selection limit was reached. This recap may not include every eligible source in the period.</p>}
      {condensed.length > 0 && <>
        <p>Longest normal-priority sources are condensed first. Notes can omit details; originals remain unchanged.</p>
        <ul className="space-y-1">
          {condensed.map(s => <li key={s.ref}>
            {onOpenArticle ? <button className="underline text-left" onClick={() => onOpenArticle(s.article_id)}>
              {refs.find(r => r.ref === s.ref)?.title || `Source ${s.ref}`}
            </button> : <span>{refs.find(r => r.ref === s.ref)?.title || `Source ${s.ref}`}</span>}
            {" · "}{s.original_chars.toLocaleString()} → {s.provided_chars.toLocaleString()} characters
          </li>)}
        </ul>
      </>}
    </div>
  </details>;
}
