import pytest
from conftest import decision, run_hook

SETUP = "node .claude/harness/setup" + ".mjs --harness h"


def call(tool, inp, agent=False):
    payload = {"tool_name": tool, "tool_input": inp}
    if agent:
        payload["agent_id"] = "a1"
    return decision(run_hook("waits.py", payload))


def test_denies_monitor_only_in_a_subagent():
    assert call("Monitor", {"command": "tail -f x"}, agent=True) == "deny"
    assert call("Monitor", {"command": "tail -f x"}) is None


@pytest.mark.parametrize(
    "inp",
    [
        {"command": SETUP, "run_in_background": True},
        {"command": "nohup " + SETUP},
        {"command": SETUP + " &"},
        {"command": "npm run test:e2e &"},
        {"command": "hb goto / & sleep 1"},
    ],
)
def test_denies_a_backgrounded_harness_command(inp):
    assert call("Bash", inp) == "deny"


@pytest.mark.parametrize(
    "cmd",
    [
        SETUP + " > log 2>&1",
        SETUP + " && hb url",
        "sleep 1 &",
        "cat > f\nrun " + SETUP + "\nthen this &",
    ],
)
def test_allows_foreground_harness_and_unrelated_background(cmd):
    assert call("Bash", {"command": cmd}) is None
