# Ownership notes

`owners.py` runs on `PostToolUse` for `Edit`, `MultiEdit`, `Write` and `NotebookEdit` from a subagent whose
`agent_type` has an entry in [`.claude/ownership.json`](../../ownership.json). When the written file is
outside that entry's paths (a trailing `/` is a folder, else one file), it adds a one-line note naming the
path and its owner (another agent, or the main session) and asks the agent to name the write in its report.
The [`delegate`](../../skills/delegate/SKILL.md) skill passes such a write on to the reviewer's brief.

It notes rather than denies, because a cross-owner write is sometimes the right call (a shared doc, a
follow-up too small to route), and the reviewer, not the hook, judges that. The tree is the nearest folder
above the file that holds `.claude/ownership.json`, so a worktree reads its own copy and a scratchpad file
is never noted. A write through `Bash` (`sed -i`, a heredoc) is not seen.
