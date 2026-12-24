# End-of-turn hooks

`format.sh`, `lint.sh` and `typecheck.sh` run on `Stop` and `SubagentStop`, at the end of every turn and every subagent; `extract.sh` runs on `SubagentStop` for `frontend-dev` only.

All four act only on **changed files** — tracked modifications against `HEAD` plus untracked files,
read NUL-delimited so Hebrew and spaced filenames survive. `typecheck.sh` is the exception in scope:
it *triggers* on a changed `.ts`/`.tsx` in `frontend/` or `mobile/` but then checks that whole
project, because `tsc` has no meaningful per-file mode. A change to `frontend/src/types.ts` or
`frontend/src/generated/` checks both, since `mobile/` imports the first type-only and it re-exports the second; a project with no `node_modules` is skipped and named. `extract.sh` likewise triggers on a changed `frontend/src` `.ts`/`.tsx`
and re-extracts the whole catalog. It runs for `frontend-dev` alone, read from the input's
`agent_type`: that agent owns the catalogs, and any other would be blocked on files it must not touch.

**The format baseline.** `format.sh` sweeps the entire repo the first time it runs in a tree and
drops [`.claude/.format-baseline`](../../.format-baseline) (git-ignored). Without that one-time pass every
later edit to a never-formatted file would arrive as a whole-file reformat diff. The per-turn pass
covers the same files the sweep does, so no file drifts until the next sweep rewrites it. A new worktree
inherits the marker — see [`.claude/skills/worktree/setup.sh`](../../skills/worktree/setup.sh).

**Pinned formatter versions.** Prettier runs only from the repo's `node_modules/.bin`, pinned by the
lockfile. A global prettier of another version formats some files differently, and once rewrote
files a cloud session never touched. Without the repo's copy, as when a cloud install failed, the hook
skips prettier, says so in its message, and writes no baseline marker. Each turn therefore
repeats the ruff sweep, which takes about a second and changes nothing. Ruff is pinned the same way
(`ruff@<version>` in `format.sh`, `lint.sh` and the root `lint` script). A bump changes all three
together, plus [`format.yml`](../../../.github/workflows/format.yml). That workflow runs both checks on
pushes to `claude/*`, so a cloud branch formatted without the pinned versions is caught before it merges.

**`lint.sh` also enforces the frontend CSS layout** — three greps asserting `main.tsx` imports no
stylesheet but `styles/tokens.css`, that `tokens.css` holds no class selector, and that a root
`index.css` hasn't come back — plus a find that blocks two module paths in one folder differing only in case (`CoursePicker.tsx` beside `coursePicker.ts`, which Windows and macOS resolve to either), and, when a frontend `.css` changed, `shared/css_ties.py`, which lists every
byte-identical selector that sets the same property in two stylesheets under the same at-rules, a tie
invisible from either file alone. It catches identical selectors only: two different selectors of equal
specificity on one element (`.a.b` vs `.b.a`, a block vs its modifier) still pass, so a green hook is not
proof of no source-order dependence. The rule and its rationale live in
[`frontend/docs/ARCHITECTURE.md`](../../../frontend/docs/ARCHITECTURE.md); the greps are only its
enforcement.

**`typecheck.sh` skips inputs that already passed and rechecks incrementally.** A full `tsc` costs
~15s, and an uncommitted `.ts` file would otherwise pay it on every turn. After a pass it stamps a
hash per project of everything its `tsc` reads that git sees — `HEAD`, the uncommitted diff and
untracked files under `frontend/` and `lib/` (it links `@faststudy/sentry` from there), or under
`mobile/` plus `frontend/src/types.ts` and `frontend/src/generated/`, and the project's `node_modules/.package-lock.json` — and an
identical hash skips that project. The stamp, the
`--incremental` build info and a `flock` live in `$TMPDIR/claude-typecheck-tree-<hash of the tree's
path>`, shared by every session and subagent on that tree and separate per worktree. The lock keeps
parallel agents from writing the build info at once; a waiter re-reads the stamp first, so it skips
when the run it waited on passed the same inputs, and after 60s it runs without the build info rather
than block. A run stamps only if the inputs hash the same afterwards, so an edit made mid-run is
never marked as passed. A stale cache is cleared by deleting that directory.

