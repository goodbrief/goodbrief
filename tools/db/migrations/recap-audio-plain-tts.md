# Upgrade recap audio to plain text-to-speech

Fresh installs use [the schema baseline](../../dev/schema.sql) directly. Existing databases need [the audio formats migration](recap-audio-formats.md) first if they still store audio on digests.

Back up the database, including profile preferences, the dictionary, editions and revisions. Drain settings writes and audio generation, including queued and running recap jobs. Keep the old API, reader and worker stopped during the switch. The old application requires fields that the new application rejects.

Run [the upgrade](recap-audio-plain-tts.up.sql) as the schema owner with stop-on-error enabled. It takes exclusive locks with a two-second lock timeout. Allow time to scan revision history. It drops the pronunciation table and version index, deletes only dictionary revisions, restores the required edition ID and removes pronunciation overrides from current editions and their revision snapshots. It leaves recording IDs, leases, audio objects, feed tokens, format choices and edition versions intact.

The upgrade also scans profile preferences. It switches explicit Gemini TTS preview selections to `gemini-3.8-flash-tts`. For automatic provider selection it removes the retired model ID so the selected provider supplies its default. Implicit Gemini selections use Flash without a profile rewrite. Saved voices, Flash-Lite and other providers stay unchanged.

Check edition and recording counts against the backup. Confirm an edition loads and saves with both formats, then resume traffic with the matching API, worker and reader. Refresh MCP tool schemas before editing audio.

For rollback, drain traffic again and run [the downgrade](recap-audio-plain-tts.down.sql) before restoring the prior application. It recreates the table, index and empty override arrays. It retains the upgraded model preferences because the prior application also supports Flash. Recover previous dictionary contents, dictionary revisions and per-edition overrides from the backup if needed. Preserve newer format edits when restoring overrides. Check runtime grants under [the owner’s default privileges](../roles.sql).
