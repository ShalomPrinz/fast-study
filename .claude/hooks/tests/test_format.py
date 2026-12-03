import json

from conftest import git, run_hook


def fmt(repo):
    p = run_hook("format.sh", {"cwd": str(repo)})
    assert p.returncode == 0
    return json.loads(p.stdout)["systemMessage"]


def test_formats_changed_python_and_waits_for_prettier_before_the_baseline(repo):
    # Without the repo's own prettier, the sweep is incomplete, so no baseline marker is written.
    (repo / "a.py").write_text("x=1\n")
    msg = fmt(repo)
    assert msg.startswith("format ✓") and "prettier skipped" in msg
    assert (repo / "a.py").read_text() == "x = 1\n"
    assert not (repo / ".claude" / ".format-baseline").exists()


def test_reports_nothing_to_do_once_baselined_and_clean(repo):
    (repo / ".claude").mkdir()
    (repo / ".claude" / ".format-baseline").write_text("t\n")
    git(repo, "add", ".claude")
    git(repo, "commit", "-qm", "marker")
    assert fmt(repo) == "format -"
