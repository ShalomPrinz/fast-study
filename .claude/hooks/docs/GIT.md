# Git rules

`commits.py` runs on `PreToolUse` for `Bash` and enforces three rules. A `git commit` whose command
contains a `Claude-Session:` trailer: a cloud session's system prompt asks for that trailer and
outranks the written rule in the [`git-commit`](../../skills/git-commit/SKILL.md) skill, so the rule is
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
looked compliant and sessions kept it; [`docs/CLOUD.md`](../../../docs/CLOUD.md) holds the rule, and
the hook reads the start branch from the transcript's first `gitBranch`.
