import json
import os
import re
import subprocess
import sys

# Git rules on Bash: no Claude-Session trailer, no git write from a subagent, and no main-session commit
# without a reviewer run since the last one (or a one-shot skip file).
ev = json.load(sys.stdin)
cmd = (ev.get("tool_input") or {}).get("command") or ""
# `git` (bare, by path or backticked), then its global options, then the subcommand.
GIT = r"(^|[\s;&|(`/])git\s+((-C|-c|--git-dir|--work-tree|--namespace)\s+\S+\s+|--?\S+\s+)*"
COMMIT = re.compile(GIT + r"commit\b")
# The everyday subcommands, and the writing forms of dual-use ones, that stage, commit, move a ref or rewrite the tree;
# a dual-use one writes when its first argument is a name, or any flag before the command ends is a writing one.
STATEFUL = (
    "add|commit|reset|checkout|switch|restore|merge|rebase|cherry-pick|revert|push|pull|rm|mv|"
    "clean|am|update-ref|update-index|stash(?!\\s+(list|show)\\b)|"
    "worktree\\s+(add|remove|move|prune|lock|unlock|repair)|"
    "tag(?=\\s+[^-\\s]|[^;&|\\n]*\\s(-\\w*[asdfmuFe]\\w*|--(annotate|sign|delete|force|message|file|create-reflog))\\b)|"
    "branch(?=\\s+[^-\\s]|[^;&|\\n]*\\s(-\\w*[dDmMcCftquU]\\w*|--(delete|move|copy|force|track|no-track|set-upstream-to|unset-upstream|create-reflog|quiet|edit-description))\\b)"
)
SKIP = os.path.join(".claude", ".review-skip")


def reviewed_since_last_commit():
    # True when a foreground reviewer finished after the session's last successful commit.
    uses, results = {}, {}
    try:
        with open(ev.get("transcript_path") or "", encoding="utf-8") as f:
            for i, line in enumerate(f):
                try:
                    d = json.loads(line)
                except ValueError:  # the last line may be mid-write
                    continue
                content = (d.get("message") or {}).get("content")
                for b in content if isinstance(content, list) else []:
                    if not isinstance(b, dict):
                        continue
                    if b.get("type") == "tool_use":
                        inp = b.get("input") or {}
                        if (
                            b.get("name") in ("Agent", "Task")
                            and inp.get("subagent_type") == "reviewer"
                        ):
                            uses[b.get("id")] = "review"
                        elif b.get("name") == "Bash" and COMMIT.search(
                            inp.get("command") or ""
                        ):
                            uses[b.get("id")] = "commit"
                    elif b.get("type") == "tool_result" and not b.get("is_error"):
                        status = (d.get("toolUseResult") or {}).get(
                            "status", "completed"
                        )
                        if (
                            isinstance(d.get("toolUseResult"), dict)
                            and status != "completed"
                        ):
                            continue
                        results[b.get("tool_use_id")] = i
    except OSError:
        return False
    last = {"review": -1, "commit": -1}
    for tid, kind in uses.items():
        if tid in results:
            last[kind] = max(last[kind], results[tid])
    return last["review"] > last["commit"]


def consume_skip():
    # The one-shot skip file in the tree being committed: present and non-empty lets one commit through.
    root = subprocess.run(
        ["git", "rev-parse", "--show-toplevel"],
        cwd=ev.get("cwd") or None,
        capture_output=True,
        text=True,
    ).stdout.strip()
    path = os.path.join(root, SKIP)
    try:
        with open(path, encoding="utf-8") as f:
            if not f.read().strip():
                return False
        os.remove(path)
        return True
    except OSError:
        return False


reason = None
if COMMIT.search(cmd) and "Claude-Session:" in cmd:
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
elif COMMIT.search(cmd) and not reviewed_since_last_commit() and not consume_skip():
    reason = (
        "No `reviewer` run has finished since this session's last commit. Run the reviewer in the "
        "foreground on exactly the paths this commit stages, fix any blocking finding, then commit "
        "(git-commit skill). Only for a commit that fixes a should-fix or cosmetic finding of an "
        f"already-reviewed change, write one line saying which finding to `{SKIP}` instead; the "
        "next commit consumes it."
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
