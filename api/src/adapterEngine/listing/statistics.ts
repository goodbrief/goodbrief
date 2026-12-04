import { localRegistry } from "../helpers/localRegistry.js";
import type { Ref, Row } from "../helpers/types.js";
import type { ListingBlock, Metric, StatisticBlock } from "./types.js";

function metric<N extends Metric>(ref: Ref<N>) {
  return localRegistry[ref.helper].compile(ref.params, "").run;
}

export function statistic(block: ListingBlock, rows: Row[], zone: string): StatisticBlock {
  const { kind, label } = block;
  switch (kind) {
    case "summary":
      return { kind, label, values: block.measures.map(m => ({ label: m.label, value: metric(m.step)(rows) })) };
    case "groupedTable": {
      let groups = localRegistry.groupByField.compile(block.group.params, "").run(rows);
      if (block.minimum) groups = localRegistry.minGroupSize.compile(block.minimum.params, "").run(groups);
      const map = block.labelMap && localRegistry.mapLabel.compile(block.labelMap.params, "").run;
      const measures = block.measures.map(m => metric(m.step));
      return { kind, label, columns: block.measures.map(m => m.label), rows: groups.map(({ key, items }) => ({
        key, label: String(map?.({ [block.group.params.field]: key }) ?? key), values: measures.map(run => run(items)),
      })) };
    }
    case "trend":
    case "timeSeries": {
      const groups = localRegistry.groupByPeriod.compile({ ...block.group.params, zone }, "").run(rows);
      const measure = metric(block.measure);
      const points = groups.map(({ key, items }) => ({ key, value: measure(items) }));
      return kind === "timeSeries" ? { kind, label, points }
        : { kind, label, value: localRegistry.trendDirection.compile(block.direction.params, "").run(points) };
    }
    case "histogram": {
      const sample = block.clip ? localRegistry.percentileClip.compile(block.clip.params, "").run(rows) : rows;
      return { kind, label, buckets: localRegistry.histogram.compile(block.bins.params, "").run(sample) };
    }
  }
}
