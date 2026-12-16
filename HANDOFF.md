# Handoff

Branch `simplify/recap-audio-plain-tts` starts at `208ff3b`. Commit `ac92cc1` simplifies recap generation and settings. Commit `10229a6` updates the guides, landing page and generated MCP reference. This work supersedes #189.

Read-aloud strips Markdown and splits text at the provider limit. Discussion sends reviewed turns unchanged to each host’s voice. Both formats check the lease before synthesis and upload. The discussion schema, single correction, factual review, worker deadlines and diagnostics remain. The xAI request enables text normalization. Subscribed podcast transcription is independent of generated audio.

Existing databases require the coordinated upgrade in `tools/db/migrations/recap-audio-plain-tts.md`. Back up settings and drain work first. The migration removes dictionary data and cleans edition snapshots while retaining versions, recordings and leases. Downgrade recreates the previous schema with empty overrides. Recover removed data from backup if needed. MCP clients should refresh tool schemas.

Local checks covered PostgreSQL migration and rollback, playback, worker fencing, settings edits, both reader controls, offline text preparation and script validation. The application and documentation builds passed. Speech and model calls were simulated. Audio quality has not been assessed. Check final-head CI before landing. No merge or release has been made.
