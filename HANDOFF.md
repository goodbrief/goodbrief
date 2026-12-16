# Handoff

Branch `fix/recap-source-figure-extraction` starts at `208ff3b`. Commit `a722057` separates discussion evidence from speech validation.

Discussion checks figures from each cited heading and item using the same number, currency and unit expansion as spoken turns. Unspoken abbreviations, symbols and identifiers can stay in the source. An unreadable figure reports the source section and stops before a correction call. Unsafe speech and unsupported figures identify the turn and remain eligible for one script correction. Neither failure reaches synthesis while unresolved.

Discussion and read-aloud now handle common abbreviations, versions, letter-number names, year phrases, times and slash separators. A short pair such as `9/4` reads as “nine slash four” without assuming a date order or fraction. The saved dictionary overrides built-in terms and edition entries take precedence. Unknown acronyms and stray symbols still block speech.

Offline speech, generation and application suites passed with database-dependent checks skipped. The public pronunciation seed retained its readings and figures in a comparison with the base commit. Both workspaces passed typecheck and build. Lint passed with warnings. Documentation, landing page and privacy checks passed locally.

Check final-head CI before the maintainer reviews and merges. Release is separate. The live test after release is a real discussion generation through transcript verification.
