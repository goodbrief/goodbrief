# Handoff

PR #190 on `simplify/recap-audio-plain-tts` starts at `208ff3b` and supersedes #189. Commit `ac92cc1` simplifies recap audio. Commit `c24e6c0` updates Gemini speech and `4544602` refreshes the guides.

Read-aloud strips Markdown and keeps the intro and section order. Gemini defaults to 3.8 Flash TTS and groups sentences into requests of up to 1,500 characters. Flash-Lite remains available. Shorter requests can use more daily calls. xAI requests English with text normalization.

Discussion sends reviewed turns unchanged to each host’s voice. The script schema, single correction, factual review, worker, deadlines and lease checks remain. Generated audio no longer needs transcription. Subscribed shows still use the separate transcription service.

Follow `tools/db/migrations/recap-audio-plain-tts.md` before upgrading an existing database. Back up settings and drain jobs first. The migration moves explicit Gemini preview choices to Flash and removes pronunciation data from settings and history. It preserves recordings and leases. Downgrade keeps Flash and restores empty override arrays. Recover removed entries from backup. Refresh MCP schemas.

Local checks covered both builds, database upgrade and rollback, playback, worker fencing, desktop and mobile controls and offline recap replay. No live model or speech calls were made. Listening quality is unverified. Check CI on the final head before landing. No merge or release has been made.
