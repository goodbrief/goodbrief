# Repository settings

Intended settings for `goodbrief/goodbrief`:

- **Features.** Issues on with issue templates; blank issues off. Wiki, projects
  and discussions off. External pull requests are closed and redirected to
  Issues.
- **Security.** Private vulnerability reporting on. Secret scanning and push
  protection on. Dependabot alerts and security updates on, grouped by
  `.github/dependabot.yml`; Dependabot version updates off.
- **Branches.** Automatic deletion of head branches on.
- **Actions.** Default workflow token read-only. Full-length commit SHA pinning
  required for all actions. Fork pull request workflows require maintainer
  approval.
- **Default-branch ruleset (`main`).** Blocks branch deletion and
  non-fast-forward pushes, requires linear history, requires a pull request
  before changes reach `main`, and requires the `application` check from
  **Application checks** (which itself requires the **Privacy checks** job to
  succeed). The only allowed merge method is rebase, which is how GitHub
  evaluates a fast-forward of the exact PR head. Admins can bypass the ruleset
  only through a pull request, never with a direct push.
- **Landing.** Land changes on `main` only via an approved fast-forward of the
  exact green PR head (see [session-workflow.md](session-workflow.md)). Do not
  use GitHub's web squash, merge or rebase buttons.
