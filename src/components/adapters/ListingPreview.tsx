import { useMemo, useState } from "react";
import { computeListingView } from "../../../api/src/adapterEngine/listing/compute";
import type { ListingDefinition, ListingState, ListingDeps } from "../../../api/src/adapterEngine/listing/types";
import type { Row } from "../../../api/src/adapterEngine/helpers/types";
import { ListingPanel } from "./ListingPanel";

export interface ListingPreviewProps {
  viewDefinition: ListingDefinition;
  records: readonly Row[];
  deps: ListingDeps;
}

export function ListingPreview({ viewDefinition, records, deps }: ListingPreviewProps) {
  const [state, setState] = useState<ListingState>({});
  const model = useMemo(() => computeListingView(viewDefinition, records, state, deps), [viewDefinition, records, state, deps]);
  return <ListingPanel model={{ ...model, dedupLabel: viewDefinition.dedup?.label, search: false, sortFields: [], hasStatistics: model.statistics.length > 0 }}
    state={state} setState={setState} statistics={model.statistics} />;
}
