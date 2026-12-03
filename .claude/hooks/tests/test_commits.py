import pytest
from conftest import decision, run_hook


def bash(cmd, agent=False):
    payload = {"tool_name": "Bash", "tool_input": {"command": cmd}}
    if agent:
        payload["agent_id"] = "a1"
    return decision(run_hook("commits.py", payload))


def test_denies_a_session_trailer_from_anyone():
    assert bash('git commit -m x -m "Claude-Session: https://x"') == "deny"
    assert bash('git -C /w commit -m x -m "Claude-Session: y"', agent=True) == "deny"


def test_allows_the_main_session_to_stage_and_commit():
    assert bash('git add a && git commit -m "x" -m "Co-Authored-By: C <c@x>"') is None


@pytest.mark.parametrize(
    "cmd",
    [
        "git add a",
        "git -C /w commit -m x",
        "git -c core.x=1 stash",
        "cd x && git checkout -- f",
        "git switch -c b",
        "git reset --hard",
        "git restore f",
        "git push",
        "git rm f",
        "git cherry-pick abc",
        "git stash",
        "git stash pop",
        "git tag v1",
        "git tag -a v1 -m x",
        "git branch -D old",
        "git branch -dr origin/x",
        "git branch -r -d origin/x",
        "git branch -t x origin/x",
        "git branch --set-upstream-to=origin/x",
        "git tag --create-reflog v1",
        "git branch --sort=x -D y",
        "git tag -l -a v1 -m x",
        "git branch feature",
        "git worktree add ../w",
        "git update-ref refs/heads/x HEAD",
        "/usr/bin/git add a",
        "echo `git add a`",
        "git --git-dir .git add a",
    ],
)
def test_denies_a_subagent_any_state_change(cmd):
    assert bash(cmd, agent=True) == "deny"


@pytest.mark.parametrize(
    "cmd",
    [
        "git status --short",
        "git diff HEAD -- a",
        "git log --grep add",
        "git -C /w show HEAD",
        "git stash-list",
        "git grep commit",
        "echo add",
        "git stash list",
        "git stash show -p",
        "git tag",
        "git tag -l 'v*'",
        "git tag --contains HEAD",
        "git tag --sort=-v:refname",
        "git tag -n3",
        "git tag -l 'release-*' && git log",
        "git branch -v --contains feat-d",
        "git branch --show-current",
        "git branch -a",
        "git worktree list",
    ],
)
def test_allows_a_subagent_read_only_git(cmd):
    assert bash(cmd, agent=True) is None
