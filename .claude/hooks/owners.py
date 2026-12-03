import json
import os
import sys
from pathlib import Path

# Notes, without blocking, a service agent's write outside its paths in .claude/ownership.json, so its
# report names it for the reviewer.
ev = json.load(sys.stdin)
kind = ev.get("agent_type") or ""
args = ev.get("tool_input") or {}
target = args.get("file_path") or args.get("notebook_path")
if not ev.get("agent_id") or not target:
    sys.exit(0)
path = Path(target)
if not path.is_absolute():
    path = Path(ev.get("cwd") or ".") / path
path = Path(
    os.path.normpath(path)
)  # a `..` through a missing folder would dodge the prefix check
# The tree is the nearest folder holding .claude/ownership.json, so a worktree reads its own copy.
for root in path.parents:
    if (root / ".claude" / "ownership.json").is_file():
        break
else:
    sys.exit(0)
agents = json.loads((root / ".claude" / "ownership.json").read_text())["agents"]
if kind not in agents:
    sys.exit(0)
rel = path.relative_to(root).as_posix()


def owns(entries):
    return any(rel == e or (e.endswith("/") and rel.startswith(e)) for e in entries)


if owns(agents[kind]):
    sys.exit(0)
owner = next((a for a, e in agents.items() if owns(e)), "the main session")
note = f"Note: `{rel}` belongs to {owner}, not {kind}; name this write in your report."
print(
    json.dumps(
        {
            "hookSpecificOutput": {
                "hookEventName": "PostToolUse",
                "additionalContext": note,
            }
        }
    )
)
