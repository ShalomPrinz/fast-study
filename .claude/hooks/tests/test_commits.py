import json
import os
import subprocess
import time
from datetime import datetime, timezone

import pytest
from conftest import decision, git, run_hook

COMMIT = 'git add a && git commit -m "x" -m "Co-Authored-By: C <c@x>"'


def bash(cmd, agent=False, cwd=None):
    payload = {"tool_name": "Bash", "tool_input": {"command": cmd}}
    if cwd:
        payload["cwd"] = str(cwd)
    if agent:
        payload["agent_id"] = "a1"
    return decision(run_hook("commits.py", payload))


def iso(t):
    return datetime.fromtimestamp(t, timezone.utc).isoformat().replace("+00:00", "Z")


def notice(use_id, status, at):
    """A background agent's completion notice as Claude Code queues it into the main transcript."""
    text = f"<task-notification>\n<tool-use-id>{use_id}</tool-use-id>\n<status>{status}</status>\n"
    return {
        "type": "queue-operation",
        "operation": "enqueue",
        "timestamp": iso(at),
        "content": text,
    }


@pytest.fixture
def session(repo, tmp_path):
    """Runs commits.py on a main-session commit after a transcript of reviewer/agent calls ending at given times."""

    def commit(*events, cmd=COMMIT):
        lines = []
        for n, (kind, status, at) in enumerate(events):
            sub = "reviewer" if kind == "review" else "backend-dev"
            use = {"name": "Agent", "input": {"subagent_type": sub}}
            lines.append(
                {
                    "type": "assistant",
                    "message": {
                        "content": [{"type": "tool_use", "id": f"t{n}", **use}]
                    },
                }
            )
            if status == "background":
                lines.append(notice(f"t{n}", "completed", at))
            elif status is not None:
                result = {
                    "type": "tool_result",
                    "tool_use_id": f"t{n}",
                    "is_error": status == "error",
                }
                lines.append(
                    {
                        "type": "user",
                        "timestamp": iso(at),
                        "message": {"content": [result]},
                        "toolUseResult": {"status": status},
                    }
                )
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


@pytest.fixture
def committed_at(repo):
    """Lands a real commit in `repo` whose reflog entry is stamped `at`."""

    def land(at):
        (repo / "f").write_text(str(at))
        git(repo, "add", "f")
        os.environ["GIT_COMMITTER_DATE"] = f"@{int(at)} +0000"
        try:
            git(repo, "commit", "-qm", "c")
        finally:
            del os.environ["GIT_COMMITTER_DATE"]

    return land


NOW = time.time()


def test_denies_a_session_trailer_from_anyone():
    assert bash('git commit -m x -m "Claude-Session: https://x"') == "deny"
    assert bash('git -C /w commit -m x -m "Claude-Session: y"', agent=True) == "deny"
    heredoc = "git commit -m \"$(cat <<'EOF'\nx\n\nClaude-Session: y\nEOF\n)\""
    assert bash(heredoc) == "deny"


def test_a_heredoc_message_body_with_an_apostrophe_still_parses(session):
    review = ("review", "completed", time.time() + 5)
    assert session(review, cmd="git commit -m \"$(cat <<'EOF'\ndon't\nEOF\n)\"") is None
    assert session(review, cmd="git commit -F - <<'EOF'\ndon't\nEOF") is None


def test_allows_the_main_session_to_stage_without_a_review():
    assert bash("git add a") is None


def test_denies_a_commit_with_no_review_in_the_session(session):
    assert session() == "deny"
    assert session(("agent", "completed", NOW)) == "deny"


def test_a_review_newer_than_the_last_commit_allows_the_next(session, committed_at):
    committed_at(NOW - 100)
    assert session(("review", "completed", NOW - 50)) is None
    assert session(("review", "completed", NOW - 150)) == "deny"


def test_one_review_covers_one_landed_commit(session, committed_at):
    committed_at(NOW - 100)
    review = ("review", "completed", NOW - 50)
    assert session(review) is None
    committed_at(NOW - 10)
    assert session(review) == "deny"


def test_a_failed_commit_keeps_the_review(session, committed_at, repo):
    committed_at(NOW - 100)
    failed = subprocess.run(["git", "-C", str(repo), "commit", "-m", "x"])
    assert failed.returncode  # nothing staged
    assert session(("review", "completed", NOW - 50)) is None


def test_an_unfinished_review_does_not_count(session):
    assert session(("review", None, NOW)) == "deny"
    assert session(("review", "async_launched", NOW)) == "deny"
    assert session(("review", "error", NOW)) == "deny"


def test_a_background_review_counts_once_its_completion_notice_lands(
    session, committed_at
):
    committed_at(NOW - 100)
    assert session(("review", "background", NOW - 50)) is None
    assert session(("review", "background", NOW - 150)) == "deny"
    assert session(("agent", "background", NOW - 50)) == "deny"


def test_a_completion_notice_counts_only_as_a_queued_notification(
    session, tmp_path, repo
):
    launch = {
        "type": "assistant",
        "message": {
            "content": [
                {
                    "type": "tool_use",
                    "id": "t0",
                    "name": "Agent",
                    "input": {"subagent_type": "reviewer"},
                }
            ]
        },
    }
    quoted = notice("t0", "completed", NOW)
    quoted = {
        "type": "user",
        "timestamp": quoted["timestamp"],
        "message": {
            "content": [
                {
                    "type": "tool_result",
                    "tool_use_id": "x",
                    "content": quoted["content"],
                }
            ]
        },
    }
    running = notice("t0", "running", NOW)
    transcript = tmp_path / "t.jsonl"
    transcript.write_text(
        "\n".join(json.dumps(x) for x in (launch, quoted, running)) + "\n"
    )
    payload = {
        "tool_name": "Bash",
        "tool_input": {"command": COMMIT},
        "cwd": str(repo),
        "transcript_path": str(transcript),
    }
    assert decision(run_hook("commits.py", payload)) == "deny"


def test_a_dry_run_or_help_is_no_commit(session):
    assert session(cmd="git commit --dry-run -m x") is None
    assert session(cmd="git commit -h") is None


def test_a_skip_file_covers_one_landed_commit(session, committed_at, repo):
    committed_at(NOW - 100)
    skip = repo / ".claude" / ".review-skip"
    skip.parent.mkdir()
    skip.write_text("")
    assert session() == "deny"
    skip.write_text("fixes the should-fix stale link from the last review\n")
    os.utime(skip, (NOW - 50, NOW - 50))
    assert session() is None
    assert session() is None  # a commit that never landed leaves it valid
    committed_at(NOW - 10)
    assert session() == "deny"


def test_finds_the_skip_file_in_the_tree_the_commit_targets(session, repo, tmp_path):
    wt = tmp_path / "wt"
    git(repo, "worktree", "add", "-q", str(wt))
    (wt / ".claude").mkdir()
    (wt / ".claude" / ".review-skip").write_text("fixes x\n")
    assert session(cmd=f"cd {wt} && git commit -m x") is None
    assert session(cmd=f"git -C {wt} commit -m x") is None
    assert session() == "deny"


def test_fails_closed_when_the_review_state_cannot_be_read(session, tmp_path):
    assert session(cmd=f"cd {tmp_path}/gone && git commit -m x") == "deny"


@pytest.mark.parametrize(
    "cmd",
    [
        "git add a",
        "git -C /w commit -m x",
        "git -c core.x=1 stash",
        "git stash pop",
        "/usr/bin/git add a",
        "echo `git add a`",
        "echo $(git add a)",
        "git --git-dir .git add a",
        'bash -c "git add -A && git commit -m wip"',
        "sh -c 'git stash'",
        "git status && git add a",
        "git status 'unbalanced",
        'echo "a <<X"\ngit add a',
        "cat <<< foo\ngit add a",
        "echo $((1<<2))\ngit add a",
    ],
)
def test_denies_a_subagent_a_state_change(cmd):
    assert bash(cmd, agent=True) == "deny"


@pytest.mark.parametrize(
    "cmd",
    [
        "git status --short",
        "git diff HEAD -- a",
        "git log --grep add",
        "git -C /w show HEAD",
        "git grep commit",
        "git stash list",
        "git branch --sort -committerdate",
        'grep -rn "use git add" .claude',
        "rg 'git commit' docs",
        "cat <<'EOF'\ndon't git add this\nEOF",
    ],
)
def test_allows_a_subagent_read_only_git(cmd):
    assert bash(cmd, agent=True) is None


def test_a_quoted_commit_is_not_gated(tmp_path):
    assert bash("rg 'git commit' docs", cwd=tmp_path) is None
