import json
import re

from conftest import HOOKS

SCRIPTS = sorted(p.name for p in HOOKS.iterdir() if p.suffix in (".py", ".sh"))


def test_every_hook_has_its_own_test_file():
    # The rule in docs/TESTS.md: a hook lands with tests, so adding one without them fails here.
    missing = [
        s
        for s in SCRIPTS
        if not (
            HOOKS / "tests" / f"test_{s.rsplit('.', 1)[0].replace('-', '_')}.py"
        ).exists()
    ]
    assert missing == []


def test_every_settings_entry_runs_an_existing_hook_through_run_sh():
    settings = json.loads((HOOKS.parent / "settings.json").read_text())
    wired = set()
    for groups in settings["hooks"].values():
        for group in groups:
            for hook in group["hooks"]:
                m = re.match(
                    r"s=([\w-]+\.(?:py|sh)); h=\.claude/hooks; ", hook["command"]
                )
                assert m and hook["command"].endswith('bash "$d/$h/run.sh" "$s"'), hook[
                    "command"
                ]
                wired.add(m[1])
    # Every hook but the dispatcher itself is wired to some event, and nothing else is.
    assert wired == set(SCRIPTS) - {"run.sh"}
