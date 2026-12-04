import json

import pytest
from conftest import decision, git, run_hook

REMOTE = {"CLAUDE_CODE_REMOTE": "true"}


@pytest.fixture
def push(repo, tmp_path):
    """Runs branches.py for a command in a cloud session that started on `claude/start-x`."""

    def run(cmd, prompt="do the task", branch="claude/my-task", env=REMOTE):
        git(repo, "switch", "-qC", branch)
        transcript = tmp_path / "t.jsonl"
        lines = [
            {"type": "system", "gitBranch": "claude/start-x"},
            {"type": "user", "message": {"content": prompt}},
        ]
        transcript.write_text("\n".join(json.dumps(x) for x in lines))
        payload = {
            "tool_name": "Bash",
            "tool_input": {"command": cmd},
            "cwd": str(repo),
            "transcript_path": str(transcript),
        }
        return decision(run_hook("branches.py", payload, env=env, cwd=repo))

    return run


def test_acts_only_in_cloud_sessions(push):
    assert push("git push origin main", env={}) is None


@pytest.mark.parametrize(
    "cmd",
    [
        "git push -u origin claude/my-task",
        "git push",
        "git push origin HEAD",
        "git push -u -o ci.skip origin claude/my-task",
        "git push --set-upstream --dry-run origin claude/my-task",
        'git commit -m "a; git push origin main"',
    ],
)
def test_allows_a_claude_slug_branch(push, cmd):
    assert push(cmd) is None


@pytest.mark.parametrize(
    "cmd",
    [
        "git push origin main",
        "git push origin ccr-abc",
        "git push --all origin",
        "git status && git push -o ci.skip origin HEAD:main",
        "FOO=1 git push origin claude/Bad_Name",
        "git push origin 'unbalanced",
        'bash -c "git push origin main"',
        "git push -u origin claude/my-task --force",
        "git push -uf origin claude/my-task",
        "git push --force-with-lease origin claude/my-task",
        "git push origin +claude/my-task",
        "git push origin --delete claude/my-task",
        "git push -d origin claude/my-task",
        "git push origin --dele claude/my-task",
        "git push origin :claude/my-task",
        "git push --mirr origin",
        "git push --prune origin claude/my-task",
    ],
)
def test_denies_any_other_branch(push, cmd):
    assert push(cmd) == "deny"


def test_denies_the_start_branch_unless_the_prompt_names_it(push):
    assert push("git push origin claude/start-x") == "deny"
    assert (
        push("git push origin claude/start-x", prompt="push to claude/start-x") is None
    )
