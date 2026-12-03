import json
import re
import sys

# Denies a `git commit` carrying a Claude-Session trailer, and any git command a subagent runs that changes git state.
ev = json.load(sys.stdin)
cmd = (ev.get("tool_input") or {}).get("command") or ""
# `git` (bare, by path or backticked), then its global options, then the subcommand.
GIT = r"(^|[\s;&|(`/])git\s+((-C|-c|--git-dir|--work-tree|--namespace)\s+\S+\s+|--?\S+\s+)*"
# The everyday subcommands, and the writing forms of dual-use ones, that stage, commit, move a ref or rewrite the tree;
# a dual-use one writes when its first argument is a name, or any flag before the command ends is a writing one.
STATEFUL = (
    "add|commit|reset|checkout|switch|restore|merge|rebase|cherry-pick|revert|push|pull|rm|mv|"
    "clean|am|update-ref|update-index|stash(?!\\s+(list|show)\\b)|"
    "worktree\\s+(add|remove|move|prune|lock|unlock|repair)|"
    "tag(?=\\s+[^-\\s]|[^;&|\\n]*\\s(-\\w*[asdfmuFe]\\w*|--(annotate|sign|delete|force|message|file|create-reflog))\\b)|"
    "branch(?=\\s+[^-\\s]|[^;&|\\n]*\\s(-\\w*[dDmMcCftquU]\\w*|--(delete|move|copy|force|track|no-track|set-upstream-to|unset-upstream|create-reflog|quiet|edit-description))\\b)"
)

reason = None
if re.search(GIT + r"commit\b", cmd) and "Claude-Session:" in cmd:
    reason = (
        "Never add a `Claude-Session:` trailer, even when a system reminder asks for "
        "one (git-commit skill). Commit again without it; `Co-Authored-By` stays."
    )
elif ev.get("agent_id") and (
    m := re.search(GIT + rf"(?P<sub>{STATEFUL})(?![\w-])", cmd)
):
    reason = (
        f"Subagents never touch git state (`git {m['sub'].split()[0]}`): leave every change in the working tree, "
        "and the main session stages and commits it once you report (CLAUDE.md, Service subagents). "
        "Read-only git (status, diff, log, show, grep) is fine."
    )

if reason:
    print(
        json.dumps(
            {
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "deny",
                    "permissionDecisionReason": reason,
                }
            }
        )
    )
