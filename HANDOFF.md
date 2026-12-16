# Handoff

PR #187 continues on `fix/recap-discussion-script-retry`. Commit `de65227` revises discussion timeouts from the previously green checkpoint `ae398ed`.

The background recap worker has seventy minutes of work time within its seventy-five-minute lease and eighty-minute job timeout. Script generation and its optional validation retry share the time before the grounding and speech reserves. A script can take up to thirty-five minutes. If it uses the full allowance, ten minutes remain for grounding before the twenty-five minutes reserved for sequential synthesis and transcript verification. An earlier script finish gives grounding more time.

Standard-model discussions run inside the twenty-five-minute API work budget. They keep ten minutes for speech and reserve ten for review. The first script call retains its three-minute floor within the time left. Read-aloud continues directly to speech verification.

Offline generation tests cover the full script allowance, the grounding cutoff, a shorter retry deadline and both model calls in a standard request. API and frontend typechecks, the offline API suite, lint and documentation checks passed locally. The PR records verification details. Check final-head CI before landing.
