import json
import os
import subprocess

from conftest import HOOKS, git


def run(name, tmp_path):
    (tmp_path / "run.sh").write_text((HOOKS / "run.sh").read_text())
    return subprocess.run(
        ["bash", str(tmp_path / "run.sh"), name],
        capture_output=True,
        text=True,
        input="",
    )


def test_picks_the_interpreter_by_extension_and_keeps_the_exit_code(tmp_path):
    (tmp_path / "a.py").write_text("import sys; print('py'); sys.exit(2)\n")
    (tmp_path / "b.sh").write_text("echo sh; exit 2\n")
    for name, out in (("a.py", "py"), ("b.sh", "sh")):
        p = run(name, tmp_path)
        assert (p.stdout.strip(), p.returncode) == (out, 2)


def test_a_missing_or_unknown_script_is_a_silent_no_op(tmp_path):
    (tmp_path / "c.txt").write_text("x\n")
    for name in ("gone.py", "gone.sh", "c.txt"):
        p = run(name, tmp_path)
        assert (p.stdout, p.returncode) == ("", 0)


def test_settings_command_falls_back_to_the_tree_that_holds_the_hook(tmp_path):
    # main has run.sh but not the new hook; the session's worktree has both, so its copy runs.
    settings = json.loads((HOOKS.parent / "settings.json").read_text())
    command = settings["hooks"]["Stop"][0]["hooks"][0]["command"]
    name = command.split(";")[0].removeprefix("s=")
    main, tree = tmp_path / "main", tmp_path / "tree"
    for root in (main, tree):
        (root / ".claude" / "hooks").mkdir(parents=True)
        (root / ".claude" / "hooks" / "run.sh").write_text(
            (HOOKS / "run.sh").read_text()
        )
    git(tree, "init", "-q")
    (tree / ".claude" / "hooks" / name).write_text("cat; exit 2\n")
    env = {**os.environ, "CLAUDE_PROJECT_DIR": str(main)}
    p = subprocess.run(
        ["bash", "-c", command],
        input="{}",
        capture_output=True,
        text=True,
        cwd=tree,
        env=env,
    )
    assert (p.stdout, p.returncode) == ("{}", 2)


def test_settings_command_skips_a_project_dir_that_predates_run_sh(tmp_path):
    # main has the hook but no run.sh yet; the worktree carrying run.sh runs its own copy.
    settings = json.loads((HOOKS.parent / "settings.json").read_text())
    command = settings["hooks"]["Stop"][0]["hooks"][0]["command"]
    name = command.split(";")[0].removeprefix("s=")
    main, tree = tmp_path / "main", tmp_path / "tree"
    for root in (main, tree):
        (root / ".claude" / "hooks").mkdir(parents=True)
        (root / ".claude" / "hooks" / name).write_text(f"echo {root.name}\n")
    (tree / ".claude" / "hooks" / "run.sh").write_text((HOOKS / "run.sh").read_text())
    git(tree, "init", "-q")
    env = {**os.environ, "CLAUDE_PROJECT_DIR": str(main)}
    p = subprocess.run(
        ["bash", "-c", command],
        input="{}",
        capture_output=True,
        text=True,
        cwd=tree,
        env=env,
    )
    assert (p.stdout, p.returncode) == ("tree\n", 0)
