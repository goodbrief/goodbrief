/** Fields used by the integration tests from EXPLAIN (ANALYZE, FORMAT JSON). */
export interface QueryPlan {
  Plans?: QueryPlan[];
  Alias?: string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Node Type": string;
  "Subplan Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
}

export function planNodes(plan: QueryPlan): QueryPlan[] {
  return [plan, ...(plan.Plans ?? []).flatMap(planNodes)];
}
