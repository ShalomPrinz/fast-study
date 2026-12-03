import json
import os
import subprocess
from pathlib import Path

import pytest

HOOKS = Path(__file__).resolve().parent.parent


def run_hook(name, payload, env=None, cwd=None):
    """Runs a hook as Claude Code does: through run.sh, the JSON payload on stdin."""
    full_env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CODE_REMOTE"}
    full_env.update(env or {})
    return subprocess.run(
        ["bash", str(HOOKS / "run.sh"), name],
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        env=full_env,
        cwd=cwd,
    )


def decision(proc):
    """The PreToolUse permission decision a hook printed, or None when it let the call through."""
    if not proc.stdout.strip():
        return None
    return json.loads(proc.stdout)["hookSpecificOutput"]["permissionDecision"]


def git(repo, *args):
    return subprocess.run(
        ["git", "-C", str(repo), *args], check=True, capture_output=True, text=True
    ).stdout


@pytest.fixture
def repo(tmp_path):
    """A git repo with one commit, so `HEAD` exists for the hooks' diffs."""
    r = tmp_path / "repo"
    r.mkdir()
    git(r, "init", "-q", "-b", "main")
    git(r, "config", "user.email", "t@t")
    git(r, "config", "user.name", "t")
    (r / "README").write_text("x\n")
    git(r, "add", "README")
    git(r, "commit", "-qm", "init")
    return r


@pytest.fixture
def tmpdir_env(tmp_path):
    """A private TMPDIR, so a hook's per-session state never leaks between tests."""
    d = tmp_path / "tmp"
    d.mkdir()
    return {"TMPDIR": str(d)}
