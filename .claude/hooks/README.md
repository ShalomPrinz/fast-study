# Hooks

Three scripts wired to `Stop` and `SubagentStop` in [`../settings.json`](../settings.json), so they
run at the end of every turn and every subagent, plus `extract.sh` on `SubagentStop` for `frontend-dev` only. They exist
to keep the repo's stated invariants — "new code lands lint-clean", "never hand-format", "zero missing
translations" — true without anyone remembering them. A fifth,
`checkpoint.py`, is wired to `PostToolUse` — see [the context checkpoint](#the-context-checkpoint). A sixth, `waits.py`, is wired to
`PreToolUse` — see [foreground waits](#foreground-waits), a seventh, `commits.py`, is too — see [git rules](#git-rules) — and an eighth, `branches.py`, acts only in cloud sessions — see [push branches](#push-branches). A ninth, `cloud-install.sh`, is wired to
`SessionStart` and acts only in cloud sessions — see [`docs/CLOUD.md`](../../docs/CLOUD.md).

| Script | Does | Blocks the turn |
| ------ | ---- | --------------- |
| `format.sh` | `ruff format` + import sort on Python, prettier on every other file it parses, in place | never |
| `lint.sh` | `ruff check` + `eslint` at bug-catching level (no style), plus the frontend CSS layout rules | yes |
| `typecheck.sh` | `tsc --noEmit` over `frontend/` | yes |
| `extract.sh` | `npm run extract` in `frontend/`, then lists `he/messages.po` entries with an empty `msgstr` | yes |

All four act only on **changed files** — tracked modifications against `HEAD` plus untracked files,
read NUL-delimited so Hebrew and spaced filenames survive. `typecheck.sh` is the exception in scope:
it *triggers* on a changed `.ts`/`.tsx` but then checks the whole project, because `tsc` has no
meaningful per-file mode. `extract.sh` likewise triggers on a changed `frontend/src` `.ts`/`.tsx`
and re-extracts the whole catalog. It runs for `frontend-dev` alone, read from the input's
`agent_type`: that agent owns the catalogs, and any other would be blocked on files it must not touch.

## Why they look the way they do

**Every entry calls `run.sh <script>`.** The settings command looks for the script and `run.sh`
under `CLAUDE_PROJECT_DIR`, else under the git top-level of the session's cwd (a worktree holding a
hook `main` lacks), and does nothing when neither has them. `run.sh` picks the interpreter by extension and
does nothing for a missing script. Adding a hook is one entry that starts with its file name.

**A passing hook's stdout is invisible.** It reaches the debug log, not the user, so the one channel
that shows up in the transcript is a `systemMessage` in JSON on stdout. That's why each script ends
in a `report()` that emits `{systemMessage, suppressOutput}` even when it did nothing — the `-`
in `lint -` is how you know the hook ran and found nothing to do, rather than silently failing.

**Blocking is `exit 2` with the failure on stderr.** That returns the message to the agent as
feedback and keeps the turn alive so it can fix the problem.

**Blocking twice on the same failure would loop forever.** A pre-existing or unfixable breakage
would otherwise re-block every time the agent tried to finish. `lint.sh`, `typecheck.sh` and `extract.sh`
each hash the failure text into `$TMPDIR/claude-{lint,typecheck,extract}-$session`; an identical hash on the next
run downgrades to a visible warning and lets the turn end. The state file is per-session and cleared
on success.

**The tree is the session's `cwd`, not `CLAUDE_PROJECT_DIR`.** A session started in the main
checkout that edits a worktree by absolute path keeps `CLAUDE_PROJECT_DIR` on main, so a hook keyed
on it checks the wrong tree and reports `-`. Each script takes the git top-level of the hook input's
`cwd`, falling back to `CLAUDE_PROJECT_DIR` and then its own `git rev-parse --show-toplevel`.

**The format baseline.** `format.sh` sweeps the entire repo the first time it runs in a tree and
drops [`../.format-baseline`](../.format-baseline) (git-ignored). Without that one-time pass every
later edit to a never-formatted file would arrive as a whole-file reformat diff. The per-turn pass
covers the same files the sweep does, so no file drifts until the next sweep rewrites it. A new worktree
inherits the marker — see [`../skills/worktree/setup.sh`](../skills/worktree/setup.sh).

**Pinned formatter versions.** Prettier runs only from the repo's `node_modules/.bin`, pinned by the
lockfile. A global prettier of another version formats some files differently, and once rewrote
files a cloud session never touched. Without the repo's copy, as when a cloud install failed, the hook
skips prettier, says so in its message, and writes no baseline marker. Each turn therefore
repeats the ruff sweep, which takes about a second and changes nothing. Ruff is pinned the same way
(`ruff@<version>` in `format.sh`, `lint.sh` and the root `lint` script). A bump changes all three
together, plus [`format.yml`](../../.github/workflows/format.yml). That workflow runs both checks on
pushes to `claude/*`, so a cloud branch formatted without the pinned versions is caught before it merges.

**`lint.sh` also enforces the frontend CSS layout** — three greps asserting `main.tsx` imports no
stylesheet but `styles/tokens.css`, that `tokens.css` holds no class selector, and that a root
`index.css` hasn't come back. The rule and its rationale live in
[`../../frontend/docs/ARCHITECTURE.md`](../../frontend/docs/ARCHITECTURE.md); the greps are only its
enforcement.

**`typecheck.sh` skips inputs that already passed and rechecks incrementally.** A full `tsc` costs
~15s, and an uncommitted `.ts` file would otherwise pay it on every turn. After a pass it stamps a
hash of everything `tsc` reads that git sees — `HEAD`, the uncommitted diff and untracked files under
`frontend/` and `lib/` (it links `@faststudy/sentry` from there), `node_modules/.package-lock.json` — and an identical hash skips the run. The stamp, the
`--incremental` build info and a `flock` live in `$TMPDIR/claude-typecheck-tree-<hash of the tree's
path>`, shared by every session and subagent on that tree and separate per worktree. The lock keeps
parallel agents from writing the build info at once; a waiter re-reads the stamp first, so it skips
when the run it waited on passed the same inputs, and after 60s it runs without the build info rather
than block. A run stamps only if the inputs hash the same afterwards, so an edit made mid-run is
never marked as passed. A stale cache is cleared by deleting that directory.

## The context checkpoint

`checkpoint.py` runs on `PostToolUse` for `*-dev` subagents only, and fires twice at most. Past
140K context it asks the agent to say which case applies: items of its brief are still unstarted,
so it finishes the current one and hands back; or only finishing work remains (tests, i18n, docs,
verification), so it continues. Either way, an item still failing after about 10 more tool calls is
handed back partial. Past 180K it says to hand back now. The `delegate` skill then briefs the
remainder to a fresh agent. Per-turn cost grows with context, so a long tail is paid for on every
turn. The cases are spelled out because agents read a numbered-step brief for one feature as a
single concern. The 10-call exit and the hard level exist because a failing test can otherwise keep
an agent looping with no bound. The hook gets the parent's
`transcript_path`, so it reads `<session>/subagents/agent-<agent_id>.jsonl` for usage. Empty
`.checkpoint` and `.checkpoint-hard` files beside it keep each level to one firing. A jump straight
past 180K sends only the hard message. It runs synchronously: a full parse of an 8.5 MB
transcript takes about 45 ms.

## Foreground waits

`waits.py` runs on `PreToolUse` for `Bash` and `Monitor` and denies the two ways agents lost track
of a run. A `Monitor` from a subagent (an input with `agent_id`): ending its turn ends a subagent, so
it re-armed instead of idling, once 32 times in 90 s. A harness command (`setup.mjs`, `test:e2e`,
`hb`) with `run_in_background`, `nohup` or a lone `&`: both exit on their own within a foreground
call's 20 minutes (`BASH_MAX_TIMEOUT_MS` in `settings.json`, raised for the main session, whose calls Claude Code never moves to the background, so a full e2e run there fits), and a backgrounded one either never notified or orphaned the real process. It
matches text per line, so a line that merely names `setup.mjs` and ends in `&` is denied too.

## Git rules

`commits.py` runs on `PreToolUse` for `Bash` and enforces three rules. A `git commit` whose command
contains a `Claude-Session:` trailer: a cloud session's system prompt asks for that trailer and
outranks the written rule in the [`git-commit`](../skills/git-commit/SKILL.md) skill, so the rule is
enforced here instead. And, from a subagent (an input with `agent_id`), any git subcommand that
stages, commits, moves a ref or rewrites the working tree in everyday use — `add`, `commit`, `reset`, `checkout`,
`switch`, `restore`, `merge`, `rebase`, `push` and the like, and the writing forms of `stash`, `tag`,
`branch` and `worktree` — since only the main session commits (root `CLAUDE.md`, Service subagents).
Read-only git stays open to subagents. It matches command text, not parsed shell, so a command that
only quotes a git write (`rg 'git add'`) is denied too, and rare plumbing (`symbolic-ref`,
`read-tree`, `notes`) is not covered.

It also gates the main session's commits on review, since one review per task let later commits go
unreviewed: a commit is denied unless a foreground `reviewer` call finished, in the session's
transcript, after its last successful commit; with no readable transcript it is denied. A background
reviewer, or one a subagent ran, never counts. The one exception is `.claude/.review-skip`
(git-ignored) at the git top-level of the session's working directory, so a worktree commit runs from
inside the worktree rather than through `git -C`: when it
holds a line naming the should-fix or cosmetic finding a commit fixes, one commit passes and the
hook deletes it, so a commit that then fails has used it up. The same text matching applies, so a
command that only quotes a commit is gated too.

## Push branches

`branches.py` runs on `PreToolUse` for `Bash` in cloud sessions only and denies a `git push` to a branch
that is not `claude/<kebab-slug>`, or to the branch the session started on unless a user prompt names it
exactly. That start branch is assigned by the cloud system prompt with a random `claude/` name, so it
looked compliant and sessions kept it; [`docs/CLOUD.md`](../../docs/CLOUD.md) holds the rule, and
the hook reads the start branch from the transcript's first `gitBranch`.

## Tests

Every hook lands with its tests, and every change to a hook's behaviour changes them in the same
commit. `tests/test_<hook>.py` (dashes become underscores) runs the hook as Claude Code does — through
`run.sh`, the JSON payload on stdin — usually on a throwaway git repo, and asserts its decision or
message. `test_coverage.py` fails when a hook has no test file of its own, or when `settings.json`
wires a hook that does not exist, or leaves one unwired. A hook that calls a slow tool (`eslint`,
`tsc`, `npm ci`) is tested on the paths that need none of it, or with a stub of it on `PATH`: its
skips, its guards and the block-then-downgrade loop. Only `test_format.py` runs a real tool, the
pinned ruff, through `uvx`. Run `uvx pytest .claude/hooks/tests -q`; CI runs it in `test.yml`.

## Scope

Linter configuration is not here: `ruff.toml` and `eslint.config.js` at the repo root are the single
config for every service, and `.prettierrc` carries the per-service semicolon split. A hook that
needs a new rule almost always wants a config change instead.

A green hook means the code parses, typechecks, and has no undefined or dead symbols. It never means
the code works.
