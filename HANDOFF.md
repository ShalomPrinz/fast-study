# Handoff — Claude dev-infra improvements

A temporary note for the next session. **Delete this file in the branch's last commit, before merge.**

## Where the work lives

Continue on branch **`claude/claude-infra`** — `git switch claude/claude-infra` (or `git fetch origin claude/claude-infra` first),
commit there and push there with `git push -u origin claude/claude-infra`. `docs/CLOUD.md` allows this because the
prompt names the branch — so **the prompt that starts the next session must name `claude/claude-infra`**, or
`.claude/hooks/branches.py` denies the push when the session started on that branch. No PR is open; do not open one
unless asked.

## Done (on the branch, all pushed)

| Commit | What |
|---|---|
| `06b2897` | `.claude/hooks/commits.py` denies subagents any git write (stage/commit/ref move/tree rewrite) |
| `2a1f293` | every `settings.json` hook entry runs through `.claude/hooks/run.sh` |
| `31f5d21` | tests for every hook in `.claude/hooks/tests/`, a coverage test, CI step in `test.yml`, the "hooks land with tests" rule |
| `55db0fc` | `docs-alignment` and `hunt-bugs` are user-only skills (`disable-model-invocation: true`); `plan-tasks` deleted |
| `d99e7bc` | fixes a `hunt-bugs` link the move broke |
| `951d438` | harness README → `.claude/harness/CLAUDE.md` index + `.claude/harness/docs/*.md` |
| `b8c8844` | `commits.py` refuses a main-session commit with no finished foreground `reviewer` run since the session's last commit; a non-empty `.claude/.review-skip` (git-ignored) lets one fix-only commit through and is deleted |

Every commit was reviewed first. Run `uvx pytest .claude/hooks/tests -q` for the hook suite (99 pass).

## Left to do

### 1. Fix `pdf-debug` — a regression from `06b2897`, needs the user's choice first

`.claude/skills/pdf-debug/SKILL.md` has a per-group `general-purpose` orchestrator subagent that runs backend-dev, the
reviewer, then commits (step 3, "the user authorised this orchestrator to commit"). Since `06b2897` a subagent's
commit is denied, and since `b8c8844` the main session's commit needs a reviewer run in the **main** transcript
(a subagent's reviewer run doesn't count). Options put to the user, no answer yet:

- **A (recommended)** — drop the orchestrator layer: the main session runs each group itself — backend-dev, reviewer, commit.
- **B** — orchestrator stops before committing; the main session re-runs the reviewer on that group's paths and commits.
- **C** — an exception: let a marked subagent commit and count subagent reviewer runs in the gate (weakens both guards).

Ask the user which, then implement and commit (reviewer first — the gate enforces it).

### 2. Open questions the user hasn't answered — ask, don't implement

1. **Ownership enforcement** — a `PreToolUse` hook on `Edit|Write` that refuses a subagent's write outside its
   `.claude/ownership.json` paths. Measured cost ≈25 ms per call. Build it? If yes: refuse outright, or only flag for the reviewer?
2. **`.claude/commands/frontend/refactor-{plan,implement}.md`** — the last two legacy commands. Moving them to skills
   renames the invocation `/frontend:refactor-plan` → `/frontend-refactor-plan`. Move them?
3. **`.claude/hooks/README.md`, `.claude/scripts/README.md`, `.claude/hunt-bugs/README.md`** — convert to `CLAUDE.md` like the harness?
4. **The `prompt-*.md` template** from the deleted `plan-tasks` — optional; it's in `git show d53d8a2:.claude/commands/plan-tasks.md`. Keep it anywhere?

The user declined a CI-push wording rule and declined a project-level `.env` deny (cloud has no `.env`).

## Things to know

- **The commit gate is text-matching.** Any Bash command whose text contains a `git … commit` (a heredoc, a Python
  string) is gated like a real commit. Edit files with the Edit/Write tools, not shell heredocs that quote git commands.
- **`waits.py` matches text the same way** — a heredoc line that names `setup.mjs` and ends in `&` is denied.
  `branches.py` (cloud only) parses the shell, so a heredoc trips it only when one of its lines starts with a push.
- **Before pushing, check the branch has no workflow run in progress** (`docs/CLOUD.md`); pushing cancels it.
  `curl -s "https://api.github.com/repos/ShalomPrinz/fast-study/actions/runs?branch=claude/claude-infra&per_page=6"`.
- The `Build and smoke-test` run on `951d438` failed only because `build-mac` never got a macOS runner (no steps,
  cancelled after 15 min in queue); every workflow on `b8c8844` passed, that one included.
