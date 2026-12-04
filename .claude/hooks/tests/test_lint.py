import json

from conftest import run_hook


def lint(repo, env):
    return run_hook("lint.sh", {"cwd": str(repo), "session_id": "s1"}, env=env)


def test_reports_nothing_to_do_on_a_clean_tree(repo, tmpdir_env):
    p = lint(repo, tmpdir_env)
    assert (p.returncode, json.loads(p.stdout)["systemMessage"]) == (0, "lint -")


def test_blocks_once_then_downgrades_an_unchanged_failure(repo, tmpdir_env):
    # The CSS layout greps need no linter installed, so they stand in for any failure.
    css = repo / "frontend" / "src" / "styles"
    css.mkdir(parents=True)
    (css / "tokens.css").write_text(".btn { color: red }\n")
    first = lint(repo, tmpdir_env)
    assert first.returncode == 2 and "no class selectors" in first.stderr
    second = lint(repo, tmpdir_env)
    assert (
        second.returncode == 0
        and "not blocking again" in json.loads(second.stdout)["systemMessage"]
    )
    # The downgrade clears the state, so the next identical failure blocks again.
    assert lint(repo, tmpdir_env).returncode == 2
