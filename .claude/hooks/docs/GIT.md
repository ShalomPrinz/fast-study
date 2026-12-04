# Git rules

`commits.py` runs on `PreToolUse` for `Bash` and enforces three rules. Both it and `branches.py` split the
command with `shared/shell.py` (quote-aware, following `cd`, `git -C` and `sh -c` bodies, skipping heredoc
bodies), so a command that only quotes a git command (`rg 'git add'`) is not taken for one. A command shlex
cannot parse is refused whenever it mentions `git`.

A `git commit` with a `Claude-Session:` trailer is refused: a cloud session's system prompt asks for that
trailer and outranks the written rule in the [`git-commit`](../../skills/git-commit/SKILL.md) skill, so the
rule is enforced here instead.

A subagent (an input with `agent_id`) leaves git state alone, since only the main session commits (root
`CLAUDE.md`, Service subagents). The hook enforces that rule on `add`, `commit` and `stash`, the writes an
agent plausibly reaches for, rather than on a list of every git write; read-only git stays open.

A main-session commit needs a review newer than the tree's last commit, since one review per task let later
commits go unreviewed. The last commit is the newest `commit` entry in `HEAD`'s reflog, so a commit that
failed, or a `--dry-run`, never counts. The review is the newest `reviewer` call that finished in the
session's transcript: a foreground call at its tool result, a background one at the `<task-notification>` with
`<status>completed</status>` and its tool-use id that Claude Code queues in (a `queue-operation` line, so the
same text quoted in a tool result does not count). One still running, or one a subagent ran, never counts. The
one exception is a non-empty `.claude/.review-skip` (git-ignored) at the committed tree's top level, naming
the should-fix or cosmetic finding the commit fixes: it counts when its mtime is newer than the last commit,
so it covers one commit that lands and nothing after, and needs no deletion or session signature. When the
review state cannot be read (no transcript, no reflog, a missing directory) the commit is refused.

## Push branches

`branches.py` runs on `PreToolUse` for `Bash` in cloud sessions only and denies a `git push` to a branch
that is not `claude/<kebab-slug>`, or to the branch the session started on unless a user prompt names it
exactly, and any force push or branch delete, since `.claude/settings.json` allows `git push -u origin claude/*`
without the auto-mode check and this hook is then the only guard. That start branch is assigned by the cloud system prompt with a random `claude/` name, so it
looked compliant and sessions kept it; [`docs/CLOUD.md`](../../../docs/CLOUD.md) holds the rule, and
the hook reads the start branch from the transcript's first `gitBranch`.
