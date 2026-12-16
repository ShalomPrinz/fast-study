# CLAUDE.md — hooks

## What this is

Scripts Claude Code runs on its own events, wired in [`../settings.json`](../settings.json). They keep
the repo's stated invariants — "new code lands lint-clean", "never hand-format", "zero missing
translations", "only the main session commits" — true without anyone remembering them.

| Script | Event | Does | Blocks |
| ------ | ----- | ---- | ------ |
| `format.sh` | `Stop`, `SubagentStop` | `ruff format` + import sort on Python, prettier on every other file it parses, in place | never |
| `lint.sh` | `Stop`, `SubagentStop` | `ruff check` + `eslint` at bug-catching level (no style), plus the frontend CSS layout rules and cross-file selector ties | the turn |
| `typecheck.sh` | `Stop`, `SubagentStop` | `tsc --noEmit` over `frontend/` and `mobile/` | the turn |
| `extract.sh` | `SubagentStop`, `frontend-dev` only | `npm run extract` in `frontend/`, then lists `he/messages.po` entries with an empty `msgstr` | the turn |
| `checkpoint.py` | `PostToolUse`, `*-dev` only | past 140K context asks a subagent whether to hand back; past 180K tells it to | never |
| `owners.py` | `PostToolUse` on file edits, subagents only | notes a write outside the agent's `.claude/ownership.json` paths | never |
| `waits.py` | `PreToolUse` `Bash\|Monitor` | denies a subagent's `Monitor` and a backgrounded harness command | the call |
| `commits.py` | `PreToolUse` `Bash\|Monitor` | denies subagent git writes, a `Claude-Session:` trailer, and an unreviewed commit | the call |
| `branches.py` | `PreToolUse` `Bash\|Monitor`, cloud only | denies a push to a branch the cloud rules forbid | the call |
| `cloud-install.sh` | `SessionStart`, cloud only | installs every package's dependencies ([`docs/CLOUD.md`](../../docs/CLOUD.md)) | never |

`run.sh` is no hook: every `settings.json` entry calls `run.sh <script>`, so adding a hook is one entry
that starts with its file name.

## Docs

Read the relevant doc before changing that area, and update it in the same pass when a change makes it stale.

| Doc | Covers |
| --- | ------ |
| [docs/DESIGN.md](docs/DESIGN.md) | why every hook looks the way it does: `run.sh`, the `systemMessage` report, `exit 2`, the no-loop downgrade, which tree a hook checks |
| [docs/END-OF-TURN.md](docs/END-OF-TURN.md) | `format.sh`, `lint.sh`, `typecheck.sh`, `extract.sh`: changed-file scope, the format baseline, pinned formatters, the CSS layout greps, the typecheck stamp |
| [docs/CHECKPOINT.md](docs/CHECKPOINT.md) | `checkpoint.py`: the two context levels and what each asks |
| [docs/OWNERS.md](docs/OWNERS.md) | `owners.py`: what counts as outside, and why it only notes |
| [docs/WAITS.md](docs/WAITS.md) | `waits.py`: the two denied ways of losing track of a run |
| [docs/GIT.md](docs/GIT.md) | `commits.py` (subagent git writes, the trailer, the review gate and `.claude/.review-skip`) and `branches.py` |
| [docs/TESTS.md](docs/TESTS.md) | `tests/`: how a hook is tested, the coverage test, CI |

## Rules

- Every hook lands with its tests, and every change to a hook's behaviour changes them in the same commit ([docs/TESTS.md](docs/TESTS.md)).
- A `PreToolUse` hook that judges git commands parses them with `shared/shell.py` rather than matching text, so a command that only quotes `git add` is not taken for one. `shared/` holds helpers, not hooks, and is tested through the hooks that import it.
- Linter configuration is not here: `ruff.toml` and `eslint.config.js` at the repo root are the single config for every service, and `.prettierrc` carries the per-service semicolon split. A hook that needs a new rule almost always wants a config change instead.
- A green hook means the code parses, typechecks, and has no undefined or dead symbols. It never means the code works.
