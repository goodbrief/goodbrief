// The saved prose is a single block. Within each placement, keep edition order.
export function placedRecapWidgets<T extends { placement: string }>(widgets: T[], header: boolean): T[] {
  const placements = header ? ["header"] : ["body", "after_body", "end"];
  return placements.flatMap(placement => widgets.filter(widget => widget.placement === placement));
}
