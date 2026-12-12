# Sentry relay

A Cloudflare Worker that turns each new Sentry issue in the `faststudy` project into a GitHub
`repository_dispatch`, which starts [`sentry-autofix.yml`](../.github/workflows/sentry-autofix.yml).
That workflow runs Claude Code on the issue and opens a draft PR with the fix, or writes why it made
none to the run's summary.

The Worker exists because Sentry's webhook can't authenticate to GitHub's API by itself. It is not part
of the app: nothing ships it, and no service calls it.

```
Sentry (issue.created) → Worker: check signature, keep faststudy → GitHub repository_dispatch
  → sentry-autofix.yml → Claude Code → branch sentry-fix/faststudy-<id> + draft PR
```

## What each piece checks

- **The Worker** answers `401` unless `Sentry-Hook-Signature` is the HMAC-SHA256 of the raw body with the
  integration's client secret. It forwards only `issue` / `created` for the `faststudy` project and
  answers everything else `200` without calling GitHub. It replies before the GitHub call, because Sentry
  treats a reply slower than one second as a timeout; a failed dispatch shows in the Worker's logs.
- **The workflow** accepts only a short id like `FASTSTUDY-1A` and a numeric issue id, and skips an issue
  whose `sentry-fix/<id>` branch already exists, so a repeated webhook opens no second PR.
- **The `fetch` job** reads the issue with `SENTRY_AUTH_TOKEN` and hands it on as an artifact, so that
  token is never in a job that runs Claude.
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
each secret has a job of its own. What that code can still reach is the Anthropic credential, the
runner's network and the run's cache token, so use a key or token you can revoke. The PR's tests run in
`test.yml`, so read the diff, test files included, before marking it ready.

## Setup

The workflow only fires once it is on the default branch, so merge it before testing.

1. **GitHub token for the Worker.** Create a fine-grained personal access token for
   `ShalomPrinz/fast-study` only, with **Contents: read and write** (what `repository_dispatch` needs) and
   **Pull requests: read and write**. The same token can also be `AUTOFIX_GITHUB_TOKEN` in step 5.
2. **Deploy the Worker.**
   ```
   cd sentry-relay
   npx wrangler@4 login
   npx wrangler@4 deploy
   ```
   Note the URL it prints, `https://fast-study-sentry-relay.<your-subdomain>.workers.dev`.
3. **Sentry internal integration.** In Sentry, Settings > Developer Settings, create a new internal
   integration: Webhook URL is the Worker URL, permission **Issue & Event: Read**, and under Webhooks
   tick **issue**. Save, then copy its **Client Secret**.
4. **Worker secrets.**
   ```
   npx wrangler@4 secret put SENTRY_CLIENT_SECRET   # the integration's client secret
   npx wrangler@4 secret put GITHUB_TOKEN           # the token from step 1
   ```
5. **GitHub repository secrets** (Settings > Secrets and variables > Actions):
   - `ANTHROPIC_API_KEY`, or `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`.
   - `SENTRY_AUTH_TOKEN`: a Sentry personal token with `event:read`, `project:read` and `org:read`, which
     `.claude/skills/debug-sentry/sentry.py` reads the issue with.
   - `AUTOFIX_GITHUB_TOKEN` (optional): the step 1 token. Without it the workflow pushes and opens the PR
     with `GITHUB_TOKEN`, which needs **Allow GitHub Actions to create and approve pull requests** turned
     on under Settings > Actions > General, and whose pushes start no other workflow, so `test.yml` won't
     run on the PR until something else pushes to it.

## Try it

Replay an existing issue without Sentry (`issue_id` is the number in the issue's Sentry URL):

```
gh api repos/ShalomPrinz/fast-study/dispatches -f event_type=sentry-issue-created \
  -f 'client_payload[short_id]=FASTSTUDY-1A' -f 'client_payload[issue_id]=1234567890'
```

Then watch the run under Actions > Sentry auto-fix. The Worker's own logs are in the Cloudflare
dashboard, or live with `npx wrangler@4 tail`.

## Develop

`node --test 'sentry-relay/test/*.test.mjs'` from the repo root runs the Worker's tests; `test.yml` runs
them on every push. The Worker has no dependencies, so there is no install step.
