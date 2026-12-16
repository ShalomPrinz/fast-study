import json
import os

from conftest import run_hook


def lint(repo, env):
    return run_hook("lint.sh", {"cwd": str(repo), "session_id": "s1"}, env=env)


def test_reports_nothing_to_do_on_a_clean_tree(repo, tmpdir_env):
    p = lint(repo, tmpdir_env)
    assert (p.returncode, json.loads(p.stdout)["systemMessage"]) == (0, "lint -")


def test_lints_mobile_typescript_with_eslint(repo, tmpdir_env, tmp_path):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "npx").write_text('#!/bin/sh\necho "stub-eslint $*"\nexit 1\n')
    (bin_dir / "npx").chmod(0o755)
    (repo / "mobile" / "src").mkdir(parents=True)
    (repo / "mobile" / "src" / "a.tsx").write_text("export const a = 1\n")
    env = {**tmpdir_env, "PATH": f"{bin_dir}:{os.environ['PATH']}"}
    p = lint(repo, env)
    assert p.returncode == 2 and "stub-eslint eslint mobile/src/a.tsx" in p.stderr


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


def _css(repo, rel, text):
    f = repo / "frontend" / "src" / rel
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(text)


def test_blocks_a_selector_two_stylesheets_set_the_same_property_on(repo, tmpdir_env):
    _css(repo, "a/A.css", ".row { color: red; padding: 0 }\n")
    _css(repo, "b/B.css", ".row { color: blue }\n")
    p = lint(repo, tmpdir_env)
    assert (
        p.returncode == 2 and ".row { color }" in p.stderr and "padding" not in p.stderr
    )


def test_passes_disjoint_properties_qualified_overrides_and_media_variants(
    repo, tmpdir_env
):
    _css(
        repo, "a/A.css", ".row { color: red }\n@keyframes spin { to { opacity: 1 } }\n"
    )
    _css(
        repo,
        "b/B.css",
        ".row { padding: 0 }\n.list .row { color: blue }\n"
        "@media (max-width: 600px) { .row { color: green } }\n"
        "/* .row { color: x } */\n@keyframes fade { to { opacity: 0 } }\n",
    )
    p = lint(repo, tmpdir_env)
    assert p.returncode == 0, p.stderr


def test_blocks_sibling_module_paths_that_differ_only_in_case(repo, tmpdir_env):
    _css(repo, "x/CoursePicker.tsx", "export {}\n")
    _css(repo, "x/coursePicker.test.ts", "export {}\n")
    p = lint(repo, tmpdir_env)
    assert p.returncode == 2 and "differ only in case" in p.stderr
