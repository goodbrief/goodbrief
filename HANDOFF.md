# Handoff

The private podcast audio branch serves per-episode capabilities with HEAD
and byte ranges. Existing feed URLs and episode GUIDs stay the same. Old and
new audio references share the same owner-bound storage reader. No schema
step is needed. Routing dependencies are pinned to reviewed patch releases.
Synthetic tests cover audio ranges, authorization and token replacement.

The landing demo on main uses one same-origin script and synthetic content.
Hosts serving it need to allow that script; otherwise the first step stays
visible with no interactive demo.

Open: merge the audio change only after review and green application CI.
Self-hosting with Docker Compose is still planned, not built.
