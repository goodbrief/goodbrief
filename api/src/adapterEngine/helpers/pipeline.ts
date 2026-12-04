import { invalid } from "../limits.js";
import type { Field } from "../types.js";
import { compileHelper } from "./registry.js";
import type { Group, Now, Point, Ref, Row, Statistic, ViewStep } from "./types.js";

type Run<T> = (rows: Row[], now: Now) => T;
type Plan =
  | { shape: "rows"; run: Run<Row[]> }
  | { shape: "groups"; run: Run<Group[]> }
  | { shape: "series"; run: Run<Point[]> }
  | { shape: "final"; run: Run<Statistic> };

// Build the composition during definition validation. Even an empty input
// detects a metric after a scalar, a trend without a series, or misplaced groups.
function append(plan: Plan, ref: Ref<ViewStep>, path: string, fields: Map<string, Field>): Plan {
  const op = compileHelper(ref, path, fields);
  if (plan.shape === "rows") {
    const before = plan.run;
    switch (op.kind) {
      case "predicate": return { shape: "rows", run: (rows, now) => before(rows, now).filter(row => op.run(row, now)) };
      case "select": return { shape: "rows", run: (rows, now) => op.run(before(rows, now)) };
      case "group": return { shape: "groups", run: (rows, now) => op.run(before(rows, now)) };
      case "histogram":
      case "metric": return { shape: "final", run: (rows, now) => op.run(before(rows, now)) };
    }
  }
  if (plan.shape === "groups") {
    const before = plan.run;
    if (op.kind === "groupFilter") return { shape: "groups", run: (rows, now) => op.run(before(rows, now)) };
    if (op.kind === "metric") return { shape: "series", run: (rows, now) =>
      before(rows, now).map(group => ({ key: group.key, value: op.run(group.items) })) };
  }
  if (plan.shape === "series" && op.kind === "trend") {
    return { shape: "final", run: (rows, now) => op.run(plan.run(rows, now)) };
  }
  invalid(path + "/helper", "incompatible pipeline step");
}

export function compilePipeline(steps: Ref<ViewStep>[], path: string, fields: Map<string, Field>): Run<Statistic> {
  let plan: Plan = { shape: "rows", run: rows => rows };
  for (const [i, step] of steps.entries()) plan = append(plan, step, path + "/" + i, fields);
  return plan.run;
}
