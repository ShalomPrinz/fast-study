import json

import pytest
from conftest import decision, run_hook

COMMIT = 'git add a && git commit -m "x" -m "Co-Authored-By: C <c@x>"'


def bash(cmd, agent=False):
    payload = {"tool_name": "Bash", "tool_input": {"command": cmd}}
    if agent:
        payload["agent_id"] = "a1"
    return decision(run_hook("commits.py", payload))


@pytest.fixture
def session(repo, tmp_path):
    """Builds a main-session transcript from (kind, ok) events and runs commits.py on a commit."""

    def commit(*events, cmd=COMMIT):
        lines = []
        for n, (kind, ok) in enumerate(events):
            tid = f"t{n}"
            if kind == "review":
                use = {"name": "Agent", "input": {"subagent_type": "reviewer"}}
            elif kind == "agent":
                use = {"name": "Agent", "input": {"subagent_type": "backend-dev"}}
            else:
                use = {"name": "Bash", "input": {"command": COMMIT}}
            lines.append(
                {
                    "type": "assistant",
                    "message": {"content": [{"type": "tool_use", "id": tid, **use}]},
                }
            )
            if ok is not None:
                result = {
                    "type": "tool_result",
                    "tool_use_id": tid,
                    "is_error": ok == "error",
                }
                entry = {"type": "user", "message": {"content": [result]}}
                if kind in ("review", "agent"):
                    entry["toolUseResult"] = {
                        "status": "completed" if ok == "done" else ok
                    }
                lines.append(entry)
        transcript = tmp_path / "t.jsonl"
        transcript.write_text("\n".join(json.dumps(x) for x in lines) + "\n")
        payload = {
            "tool_name": "Bash",
            "tool_input": {"command": cmd},
            "cwd": str(repo),
            "transcript_path": str(transcript),
        }
        return decision(run_hook("commits.py", payload))

    return commit


def test_denies_a_session_trailer_from_anyone():
    assert bash('git commit -m x -m "Claude-Session: https://x"') == "deny"
    assert bash('git -C /w commit -m x -m "Claude-Session: y"', agent=True) == "deny"


def test_allows_the_main_session_to_stage_without_a_review():
    assert bash("git add a") is None


def test_denies_a_commit_with_no_review_in_the_session(session):
    assert session() == "deny"
    assert session(("agent", "done")) == "deny"


def test_allows_a_commit_after_a_finished_review(session):
    assert session(("review", "done")) is None
    assert session(("commit", "ok"), ("review", "done")) is None


def test_one_review_covers_one_commit(session):
    assert session(("review", "done"), ("commit", "ok")) == "deny"


def test_a_failed_or_denied_commit_keeps_the_review(session):
    assert session(("review", "done"), ("commit", "error")) is None


def test_an_unfinished_review_does_not_count(session):
    assert session(("review", None)) == "deny"
    assert session(("review", "async_launched")) == "deny"
    assert session(("review", "error")) == "deny"


def test_a_skip_file_lets_exactly_one_commit_through(session, repo):
    skip = repo / ".claude" / ".review-skip"
    skip.parent.mkdir()
    skip.write_text("")
    assert session(("review", "done"), ("commit", "ok")) == "deny"
    skip.write_text("fixes the should-fix stale link from the last review\n")
    assert session(("review", "done"), ("commit", "ok")) is None
    assert not skip.exists()
    assert session(("review", "done"), ("commit", "ok")) == "deny"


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
