# Handoff

Branch `fix/recap-discussion-script-retry` starts at `8a5c616`. Commit `5d427e7` addresses the discussion script failure reported after #184.

Discussion requests now constrain the model to the configured host names, the indices of nonempty input sections and a turn count between the number of hosts and the speech chunk limit. Local validation still checks speaker participation, section order, figures and coverage. A short script reports the minimum turn count. A script with enough turns that omits a host identifies the missing speakers.

A completed, parsed script that fails validation gets one corrective request using the same settings and recap. The lease is checked before each request. The correction uses the validation reason. Rejected model text stays out of the prompt. Incomplete responses, malformed JSON and request errors stop generation. An accepted script goes through the existing grounding review before synthesis. Read-aloud follows its existing direct narration path.

API typecheck, build, startup import and local database suites passed. Offline generation tests exercised both provider request builders, the retry cap, lease loss and the read-aloud path. The podcast format guide and changelog describe the correction. The database format and installation steps are unchanged.

The branch is prepared for PR review. Check the PR head for CI status before landing.
