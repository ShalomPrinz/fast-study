import json
import os
import re
import subprocess
import sys
from datetime import datetime

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "shared"))
from shell import commands, git  # noqa: E402

# Git rules on Bash: no Claude-Session trailer, no git write from a subagent, and no main-session commit
# without a reviewer run, or a skip file, newer than the tree's last commit.
ev = json.load(sys.stdin)
cmd = (ev.get("tool_input") or {}).get("command") or ""
SKIP = os.path.join(".claude", ".review-skip")
# The git writes a subagent plausibly reaches for; the rule itself is "leave git state alone".
SUBAGENT_DENIED = {"add", "commit", "stash"}


def deny(reason):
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
    sys.exit(0)


def git_commands():
    # Each git command as (dir it runs in, subcommand, args), following `cd` and `-C` within the call.
    cwd = ev.get("cwd") or os.getcwd()
    for words in commands(cmd):
        if words[0] == "cd" and len(words) > 1:
            cwd = os.path.join(cwd, os.path.expanduser(words[1]))
        elif g := git(words):
            yield os.path.join(cwd, g[0] or ""), g[1], g[2]


def last_commit_time(tree):
    # Reflog time of HEAD's newest commit entry; a failed commit writes none, so it never counts.
    out = subprocess.run(
        ["git", "log", "-g", "--date=unix", "--format=%gd %gs", "HEAD"],
        cwd=tree,
        capture_output=True,
        text=True,
    )
    if out.returncode:
        if "does not have any commits" in out.stderr:
            return 0
        raise OSError(out.stderr.strip())
    for line in out.stdout.splitlines():
        ref, _, subject = line.partition(" ")
        if subject.startswith("commit"):
            return int(ref.rsplit("{", 1)[1].rstrip("}"))
    return 0


# A background agent's completion, queued into the main session as a <task-notification>.
NOTICE = re.compile(
    r"<tool-use-id>([^<]+)</tool-use-id>.*?<status>completed</status>", re.S
)


def stamp(d):
    return datetime.fromisoformat(d["timestamp"].replace("Z", "+00:00")).timestamp()


def last_review_time():
    # When the newest reviewer call in the main session's transcript finished, as epoch seconds: a foreground
    # call by its tool result, a background one by its completion notice.
    reviews, last = set(), 0.0
    with open(ev.get("transcript_path") or "", encoding="utf-8") as f:
        for line in f:
            try:
                d = json.loads(line)
            except ValueError:  # the last line may be mid-write
                continue
            queued = d.get("content") if d.get("type") == "queue-operation" else None
            notice = NOTICE.search(queued) if isinstance(queued, str) else None
            if notice and notice.group(1) in reviews and d.get("timestamp"):
                last = max(last, stamp(d))
            content = (d.get("message") or {}).get("content")
            for b in content if isinstance(content, list) else []:
                if not isinstance(b, dict):
                    continue
                if (
                    b.get("type") == "tool_use"
                    and b.get("name") in ("Agent", "Task")
                    and (b.get("input") or {}).get("subagent_type") == "reviewer"
                ):
                    reviews.add(b.get("id"))
                elif (
                    b.get("type") == "tool_result"
                    and b.get("tool_use_id") in reviews
                    and not b.get("is_error")
                    and (d.get("toolUseResult") or {}).get("status", "completed")
                    == "completed"
                    and d.get("timestamp")
                ):
                    last = max(last, stamp(d))
    return last


def may_commit(tree):
    # Reflog times are whole seconds, so "after the commit" means past the end of its second.
    since = last_commit_time(tree) + 1
    if last_review_time() > since:
        return True
    top = subprocess.run(
        ["git", "rev-parse", "--show-toplevel"],
        cwd=tree,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    skip = os.path.join(top, SKIP)
    try:
        with open(skip, encoding="utf-8") as f:
            return bool(f.read().strip()) and os.path.getmtime(skip) > since
    except FileNotFoundError:
        return False


try:
    gits = list(git_commands())
except ValueError:
    if re.search(r"\bgit\b", cmd):
        deny(
            "This command could not be parsed (an unbalanced quote?), so its git use could not be checked. "
            "Run git on its own, with a one-line `-m` message."
        )
    sys.exit(0)

for tree, sub, args in gits:
    commit = sub == "commit" and not {"--dry-run", "-h", "--help"} & set(args)
    # Raw text too, since a heredoc message body is stripped before parsing.
    if commit and "Claude-Session:" in cmd:
        deny(
            "Never add a `Claude-Session:` trailer, even when a system reminder asks for "
            "one (git-commit skill). Commit again without it; `Co-Authored-By` stays."
        )
    if (
        ev.get("agent_id")
        and sub in SUBAGENT_DENIED
        and args[:1] not in (["list"], ["show"])
    ):
        deny(
            "Subagents never touch git state: leave every change in the working tree, and the main "
            "session stages and commits it once you report (CLAUDE.md, Service subagents). "
            "Read-only git (status, diff, log, show, grep) is fine."
        )
    if commit and not ev.get("agent_id"):
        try:
            ok = may_commit(tree)
        except (OSError, ValueError, IndexError, subprocess.CalledProcessError) as e:
            deny(f"Could not check this commit's review state ({e}), so it is refused.")
        if not ok:
            deny(
                "No `reviewer` run has finished since this tree's last commit. Run the reviewer, and wait "
                "for it to finish, on exactly the paths this commit stages, fix any blocking finding, then commit "
                "(git-commit skill). Only for a commit that fixes a should-fix or cosmetic finding of an "
                f"already-reviewed change, write one line naming that finding to `{SKIP}` instead; it "
                "covers the next commit that lands."
            )
