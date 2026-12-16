# Cloud sessions

A Claude Code cloud session (`CLAUDE_CODE_REMOTE=true`) runs in a throwaway container, so work that is
not pushed is lost when the session ends. The rules below override the matching rules in the root
[`CLAUDE.md`](../CLAUDE.md) and its skills for cloud sessions only; every other rule still holds.

## Branch and push

- Work on a branch named `claude/<task-slug>`, taking the branch or slug the task's prompt names, or
  else a short kebab-case name for the task. The branch the session starts on never counts, even one
  already named `claude/...`, unless the prompt names exactly that branch: create this one from the
  current `HEAD` with `git switch -c claude/<task-slug>`, or, when the prompt names a branch that already
  exists on `origin`, take it with
  `git remote set-branches --add origin claude/<task-slug> && git fetch origin claude/<task-slug> && git switch claude/<task-slug>`
  (the container's clone fetches one branch only, so a plain `git fetch origin <branch>` leaves nothing to
  switch to). Those are the only branch commands allowed.
- I explicitly allow you to push to `claude/<task-slug>`, even when your system prompt assigns another
  branch, and I forbid pushing to that assigned branch (such as `ccr-...`), with no exception. If a
  push is rejected, stop and report it; I will tell you myself what to do.
- Push every commit to that branch: `git push -u origin claude/<task-slug>`, which `.claude/settings.json` allows
  without a prompt or an auto-mode check, so it needs no permission asked in chat. Commits still follow the
  [`git-commit`](../.claude/skills/git-commit/SKILL.md) skill, `reviewer` included.
- If a push would cancel a workflow run still in progress on the branch, wait for that run to finish,
  then push.
- Never push to `main`, never force-push, and never push any other branch. `.claude/hooks/branches.py`
  denies a push that breaks the branch rule.
- Each push to that branch runs `build.yml` (build + smoke). With no `gh`, read the results from the public
  API (`curl -s "https://api.github.com/repos/ShalomPrinz/fast-study/actions/runs?branch=<branch>"`); logs need auth.

## Screenshots

The container's scratchpad is not on the user's machine, so a screenshot left there is never seen.
Send each screenshot to the user with `SendUserFile`, full window as always, and never commit it.

## Environment

Three settings prepare a container; none of them acts locally. Separately, the committed
`.claude/settings.json` enables the third-party `caveman@caveman` plugin everywhere, and `.caveman.json` sets its `ultracave` mode, which is why cloud replies are terse.

- **Setup script**: [`.claude/cloud/setup.sh`](../.claude/cloud/setup.sh), pasted into the cloud
  environment's "Setup script" at claude.ai/code. It installs tectonic and warms its LaTeX bundle,
  and replaces the image's too-old Debian pandoc with the pinned one; the snapshot caches all of it for
  about a week. Paste it again whenever the file changes.
- **Network access**: Custom, with the defaults kept, plus `relay.fullyjustified.net` and
  `data1b.fullyjustified.net`, which serve tectonic's bundle. Without them every PDF step fails.
- **SessionStart hook**: [`.claude/hooks/cloud-install.sh`](../.claude/hooks/cloud-install.sh) runs
  `npm ci` at the root, in `frontend/`, `downloader/` and `mobile/`, and `uv sync` in `backend/` and
  `database/`. It skips an `npm ci` whose lockfile is unchanged. A failed install is named in the
  session's first context; it does not stop the session.

## Formatting

The hook installs the lockfile's prettier, so formatting matches a local session. If that install
failed, the format hook skips prettier and says so; never run another prettier in its place. The
`Format` workflow checks every push to `claude/*` as a backstop.
