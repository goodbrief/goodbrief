# Repository setup at launch

- Enable issues and the issue templates. Disable the wiki and projects.
- Enable private vulnerability reporting and confirm the form opens. Confirm
  the fallback security mailbox and maintainers team in CODEOWNERS are reachable.
- Enable secret scanning, push protection, the dependency graph, Dependabot
  alerts and security updates. Review dependency changes before merging.
- Protect the default branch with a ruleset. Restrict pushes and merges to
  maintainers, block force pushes and deletions, and require reviewed checks.
- Give Actions a read-only default token and require approval for all outside
  collaborators’ fork workflow runs. Keep secrets out of fork jobs.
- Restrict pull requests to collaborators where supported. In the interim,
  maintainers close external pull requests and direct contributors to Issues.

Require the **Privacy checks** job from **Application checks** in the default
branch ruleset. It scans the checkout and the full PR base-to-head commit
range, including commit identities. Pushes to the default branch use the
before-to-after range. The job runs with read-only access and uses the public
rules. Keep optional local deny files outside GitHub.
