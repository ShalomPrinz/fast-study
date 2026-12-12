# Sentry relay

A Cloudflare Worker that turns each new or regressed Sentry issue in the `faststudy` project into a run of
[`sentry-autofix.yml`](../.github/workflows/sentry-autofix.yml) on the `sentry-autofix-runner` branch.
That workflow runs Claude Code on the issue and opens a draft PR with the fix, or writes why it made
none to the run's summary.

The Worker exists because Sentry's webhook can't authenticate to GitHub's API by itself. It is not part
of the app: nothing ships it, and no service calls it.

```
Sentry (issue created, or unresolved as regressed) → Worker: check signature, keep faststudy
  → workflow_dispatch on sentry-autofix-runner → sentry-autofix.yml → Claude Code
  → branch sentry-fix/faststudy-<id>[-<n>] + draft PR
```

## What each piece checks

- **The Worker** answers `401` unless `Sentry-Hook-Signature` is the HMAC-SHA256 of the raw body with the
  integration's client secret. It forwards only `issue` / `created`, and `issue` / `unresolved` with
  substatus `regressed`, for the `faststudy` project, and answers everything else (a manual unresolve
  included) `200` without calling GitHub. It replies before the GitHub call, because Sentry
  treats a reply slower than one second as a timeout; a failed dispatch shows in the Worker's logs.
- **The runner branch.** The run is on `sentry-autofix-runner`, never `main`. A run's cache writes are
  scoped to its own branch, and `main` can't restore a sibling branch's caches, so nothing the Claude job
  leaves in the cache can reach the release build. `test.yml` and `e2e.yml` still restore this branch's
  caches, but they hold no secrets and a read-only token, and `publish.yml` releases only `main`'s builds.
  Never dispatch `build.yml` on this branch: it would restore those caches with its secrets in reach. The
  branch holds no code of its own: every job checks out `main`, and the branch only supplies the workflow
  file. `sentry-autofix-sync.yml` points it at `main` whenever `sentry-autofix.yml` changes there, and the
  workflow runs only on this branch and stops when the branch's copy of it differs from `main`'s, so a
  run that lands before the sync, or after a failed one, stops with a message and must be replayed.
- **The workflow** accepts only a short id like `FASTSTUDY-1A`, a numeric issue id and a trigger
  (`created` or `regressed`), and skips an issue that already has an open fix PR, so a repeated webhook
  opens no second PR while the first is open. The fix branch is `sentry-fix/<id>`, or `sentry-fix/<id>-<n>` when an earlier fix's
  branch still exists, and a regression's prompt points Claude at the earlier `Fixes` commit. Every job
  checks out the same `main` commit, read when the run starts.
- **The `fetch` job** reads the issue with `SENTRY_AUTH_TOKEN` and hands it on as an artifact, so that
  token is never in a job that runs Claude. It adds the open `sentry-fix/*` PRs (title, description,
  files), and Claude makes no change when one of them already fixes the same root cause. Two issues
  whose runs overlap can't see each other's PR, so each still gets one.
- **The `investigate` job** runs Claude with the Anthropic credential and the job's read-only
  `GITHUB_TOKEN`, no persisted git credential and no dependency caches. Claude can edit the checkout and
  run the repo's tools but not commit or push; the job's only output is a patch and Claude's structured
  result.
- **The `open-pr` job** runs no model and no repository code. It refuses a patch that touches `.github/`,
  `.claude/`, `.vscode/`, `.mcp.json` or a dependency manifest or lock file (case-insensitively), then
  commits with a `Fixes FASTSTUDY-<id>` trailer (which resolves the issue once the fix ships in a
  release), pushes, and opens the draft PR.

Sentry event text (messages, breadcrumbs, request data) can be written by anyone, because the DSN ships
inside the app, so treat it as hostile. Code Claude runs can read any secret of its own job, which is why
each secret has a job of its own. What that code can still reach is the Anthropic credential and the
runner's network, so use a key or token you can revoke. It can also write caches, but only in the runner
branch's scope, which only runs without secrets read on their own. The PR's tests run in `test.yml`, so read
the diff, test files included, before marking it ready.

## Setup

Steps 1 and 2 go before merging, so the merge itself creates the runner branch.

1. **GitHub tokens.** Create three fine-grained personal access tokens for `ShalomPrinz/fast-study` only:
   one with **Actions: read and write** for the Worker (what `workflow_dispatch` needs), one with
   **Contents** and **Pull requests: read and write** for `AUTOFIX_GITHUB_TOKEN`, and one with
   **Contents** and **Workflows: read and write** for `AUTOFIX_RUNNER_TOKEN`.
2. **Runner branch token.** Add `AUTOFIX_RUNNER_TOKEN` as a repository secret. On merge,
   `sentry-autofix-sync.yml` creates `sentry-autofix-runner` from `main`, and it moves the branch again
   whenever `sentry-autofix.yml` changes. Without the secret, that run fails and asks for it; then add it
   and run the workflow by hand, or run `git push origin origin/main:refs/heads/sentry-autofix-runner`.
3. **Deploy the Worker.**
   ```
   cd sentry-relay
   npx wrangler@4 login
   npx wrangler@4 deploy
   ```
   Note the URL it prints, `https://fast-study-sentry-relay.<your-subdomain>.workers.dev`.
4. **Sentry internal integration.** In Sentry, Settings > Developer Settings, create a new internal
   integration: Webhook URL is the Worker URL, permission **Issue & Event: Read**, and under Webhooks
   tick **issue**. Save, then copy its **Client Secret**.
5. **Worker secrets.**
   ```
   npx wrangler@4 secret put SENTRY_CLIENT_SECRET   # the integration's client secret
   npx wrangler@4 secret put GITHUB_TOKEN           # the Actions token from step 1
   ```
6. **GitHub repository secrets** (Settings > Secrets and variables > Actions), beside
   `AUTOFIX_RUNNER_TOKEN` from step 2:
   - `ANTHROPIC_API_KEY`, or `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`.
   - `SENTRY_AUTH_TOKEN`: a Sentry personal token with `event:read`, `project:read` and `org:read`, which
     `.claude/skills/debug-sentry/sentry.py` reads the issue with.
   - `AUTOFIX_GITHUB_TOKEN` (optional): the Contents and Pull requests token from step 1. Without it the
     workflow pushes and opens the PR with `GITHUB_TOKEN`, which needs **Allow GitHub Actions to create and
     approve pull requests** turned on under Settings > Actions > General, and whose pushes start no other
     workflow, so `test.yml` won't run on the PR until something else pushes to it.

## Try it

Replay an existing issue without Sentry (`issue_id` is the number in the issue's Sentry URL):

```
gh workflow run sentry-autofix.yml --ref sentry-autofix-runner -f short_id=FASTSTUDY-1A -f issue_id=1234567890 -f trigger=created
```

Then watch the run under Actions > Sentry auto-fix. The Worker's own logs are in the Cloudflare
dashboard, or live with `npx wrangler@4 tail`.

## Develop

`node --test 'sentry-relay/test/*.test.mjs'` from the repo root runs the Worker's tests; `test.yml` runs
them on every push. The Worker has no dependencies, so there is no install step.
