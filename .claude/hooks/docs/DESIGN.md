# Hook design

Why every hook here looks the way it does.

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
on it checks the wrong tree and reports `-`. Each script that checks a tree takes the git top-level of the hook input's
`cwd`, falling back to `CLAUDE_PROJECT_DIR` and then its own `git rev-parse --show-toplevel`; `owners.py` instead walks up from the file it was given.
