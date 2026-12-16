# Handoff

Branch `fix/recap-worker-memory` starts at `b34428b`. Commit `a23d76e` changes episode assembly and upload. Commit `8b388c9` handles expired audio leases and updates the guides.

Read-aloud and discussion now append each speech segment to one private temporary file. WAV output gets a single header with the final PCM length. MP3 bytes stay in order. The storage client streams the completed file in bounded chunks after a lease check. The payload cap, duration, enclosure size, object precondition and publication fence are unchanged.

Cloud Run counts the temporary file against instance memory. Budget for one file per concurrent recording plus provider responses and upload buffers. A synthetic long WAV had identical bytes and lower peak process memory through a loopback upload. Interrupted writes and uploads cleaned up locally.

Digest and MCP reads derive a retryable failure when an unsaved recording has an expired heartbeat. The boundary remains inclusive. The reader can observe a late renewal through expiry and never resubmits during polling. A retry still needs an explicit request.

Local checks covered both builds, disposable PostgreSQL, worker fencing, feed playback, browser controls at both widths and documentation. No database migration or deployment change is included. Live synthesis and hosted memory use remain unverified.

This checkpoint precedes push and PR checks. Verify CI on the final head before landing. No merge or release has been made.
