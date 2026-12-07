# Working on GoodBrief: sessions, branches and handoffs

GitHub is the exchange point for code, decisions and handoffs. No machine's
processes, terminal history, credentials or ignored local state are a handoff.
`AGENTS.md` is the shared instruction entry point; `CLAUDE.md` imports it.

## Pick up a task

1. Read `AGENTS.md`, all of `HANDOFF.md` and the docs for the subsystem.
2. Check what is checked out:

   ```sh
   git status --short
   git branch --show-current
   git log -1 --oneline
   git remote -v
   git fetch origin --prune
   ```

   Preserve edits, untracked files and local-only commits. Do not reset, clean,
   overwrite or blindly stash unfinished work. The only remote of this clone is
   `origin` (`goodbrief/goodbrief`).
3. Continuing: inspect the existing PR and switch to its branch only when the
   checkout is safe; use `git pull --ff-only`. If it diverges, inspect both
   histories and preserve both; never force-push to hide a mismatch.
4. New work: start a branch from clean, current `main`, linked to an issue.
5. Run `bash scripts/hooks/install.sh` once per clone (pre-push privacy scan).

## One writer per branch

One active writer per branch. Hand off through a pushed checkpoint. Concurrent
tasks use different branches and coordinate shared interfaces. Before merging,
fetch `main`, reconcile code and docs, and wait for CI on the reconciled head. A
clean local `main` does not mean every PR is merged: check open work before
calling the project up to date.

## Pull requests and CI

- Open a PR from a branch of this repo for every change and wait for required
  checks. Keep all PR text free of private data.
- The PR body lists findings or changes, verification commands with test counts,
  lines added versus removed, docs/landing updates made (or "none needed" with
  reason), and what is not done.
- **Public authorship.** The author of every PR, issue and comment is public.
  The maintainer's own GitHub account may open PRs and issues and comment.
  Commits always use the neutral GoodBrief identity.
- **Branch cleanup.** The repository deletes a PR's head branch automatically
  when GitHub marks it merged, which includes an approved fast-forward of the
  exact PR head. When a PR is abandoned or superseded, close it with a one-line
  reason and delete its branch in the same step. Check
  `git ls-remote --heads origin` at closeout and delete no branch that has an
  open PR or another writer.
- Before a public merge, verify the exact PR head and the merge actor. Do not
  use a server-generated squash commit from a personal profile: the resulting
  author or committer can differ from the neutral identities checked on the
  branch. Only use a maintainer-approved merge method with both final identities
  controlled. If no such path is available, leave the green PR for the
  maintainer; do not experiment on public main.
- An approved fast-forward can preserve both identities: use a single
  scanned commit whose parent is current main and whose exact SHA is the
  green PR head. Fetch main and the PR head, verify **Privacy checks** and the
  other required checks succeeded for that head, then run this read-only
  preflight from the reviewed checkout. Supply full SHAs.

  ```sh
  bash scripts/check-ff-landing.sh "$before" "$green_pr_head"
  ```

  Continue only on exit 0. Push that exact head with the installed pre-push
  hook, an active ruleset and an ordinary, non-force push.
  Verify GitHub records the rule evaluation as passed, not bypassed, and
  marks the PR merged at that SHA. If the rules reject it, stop; never
  disable or bypass the rules to land a change.
- After an approved merge, fetch the actual public main and run
  `python3 -B scripts/scan/scan.py range "$before..$after" --ref refs/heads/main`
  on the pre-merge and resulting SHAs. Do not display raw identity metadata,
  and do not treat a green PR head as evidence about the resulting commit. If
  the scan fails, stop and notify the maintainer privately. Also verify the
  **Privacy checks** job succeeded on the push to main at the resulting SHA.
- If the change touches a layer-sensitive file (see AGENTS.md), say so in the title.
- If the change alters the adapter interface, the schema baseline or sender
  placeholders, flag the compatibility change so an operator can check the
  pinned public commit with a private config-only layer before upgrading.
- A green PR and a merge are not a release. Only the maintainer's private
  deployment releases anything; the public repo contains no deployment
  automation and no credentials.

## Leave a useful checkpoint

- Inspect the whole diff and the untracked files. Stage exact paths. Never stage
  `.env*`, auth caches, local databases, logs, dumps or unrelated work.
- **Rewrite** `HANDOFF.md` (never append) with every merge, in the landing PR or
  an immediate follow-up PR in the same session: under 40 lines, about 1,500
  characters, plain sentences (branch and source checkpoint, what changed,
  verified state, decisions, open issues, next step and blockers). Put test
  counts and lines added/removed in the PR body, not in `HANDOFF.md`. It never
  contains production state, accounts, people, credentials or hostnames of a
  real deployment.
- State whether work is committed, pushed, merged. A merged change is not
  deployed. If blocked before pushing, report the local checkpoint and the exact
  failure.

## What is public

Everything: code, commits, issues, PRs, CI logs and artifacts. Use synthetic data
and example.com. If something sensitive was pushed, stop and tell the maintainer
without repeating it; do not try to fix it by force-pushing `main`.
