import json

import pytest
from conftest import run_hook


@pytest.fixture
def agent(tmp_path):
    """A parent transcript path and a subagent transcript whose context size the test sets."""
    parent = tmp_path / "session.jsonl"
    sub = tmp_path / "session" / "subagents" / "agent-a1.jsonl"
    sub.parent.mkdir(parents=True)

    def at(tokens, kind="backend-dev"):
        usage = {"input_tokens": 10, "cache_read_input_tokens": tokens - 10}
        sub.write_text(
            json.dumps({"type": "assistant", "message": {"usage": usage}})
            + "\n{partial"
        )
        p = run_hook(
            "checkpoint.py",
            {"agent_id": "a1", "agent_type": kind, "transcript_path": str(parent)},
        )
        assert p.returncode == 0
        return (
            json.loads(p.stdout)["hookSpecificOutput"]["additionalContext"]
            if p.stdout
            else ""
        )

    return at


def test_silent_below_the_soft_level(agent):
    assert agent(139_000) == ""


def test_each_level_fires_once(agent):
    assert "passed 140K" in agent(150_000)
    assert agent(160_000) == ""
    assert "Hand back now" in agent(181_000)
    assert agent(190_000) == ""


def test_a_jump_past_the_hard_level_sends_only_the_hard_message(agent):
    assert "Hand back now" in agent(200_000)
    assert agent(200_000) == ""


def test_ignores_agents_that_are_not_service_agents(agent):
    assert agent(200_000, kind="reviewer") == ""
