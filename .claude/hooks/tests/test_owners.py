import json

import pytest
from conftest import run_hook

OWNERSHIP = {
    "agents": {
        "backend-dev": ["backend/"],
        "downloader-server-dev": ["downloader/server/", "downloader/CLAUDE.md"],
        "reviewer": [],
    }
}


@pytest.fixture
def tree(tmp_path):
    (tmp_path / ".claude").mkdir()
    (tmp_path / ".claude" / "ownership.json").write_text(json.dumps(OWNERSHIP))
    return tmp_path


def note(tree, path, kind="backend-dev", agent_id="a1", tool="Edit"):
    key = "notebook_path" if tool == "NotebookEdit" else "file_path"
    payload = {
        "tool_name": tool,
        "tool_input": {key: str(path)},
        "cwd": str(tree),
        "agent_type": kind,
    }
    if agent_id:
        payload["agent_id"] = agent_id
    p = run_hook("owners.py", payload)
    assert p.returncode == 0, p.stderr
    return (
        json.loads(p.stdout)["hookSpecificOutput"]["additionalContext"]
        if p.stdout
        else ""
    )


def test_silent_inside_its_own_folder(tree):
    assert note(tree, tree / "backend" / "app.py") == ""


def test_notes_another_agents_folder_and_names_the_owner(tree):
    n = note(tree, tree / "downloader" / "server" / "x.js")
    assert "`downloader/server/x.js` belongs to downloader-server-dev" in n


def test_a_file_entry_matches_only_that_file(tree):
    assert (
        note(tree, tree / "downloader" / "CLAUDE.md", kind="downloader-server-dev")
        == ""
    )
    assert "downloader/README.md" in note(
        tree, tree / "downloader" / "README.md", kind="downloader-server-dev"
    )


def test_a_folder_entry_does_not_match_a_sibling_prefix(tree):
    assert "the main session" in note(tree, tree / "backend-old" / "x.py")


def test_unowned_path_is_the_main_sessions(tree):
    assert "belongs to the main session" in note(tree, tree / "CLAUDE.md")


def test_relative_path_resolves_against_cwd(tree):
    assert "the main session" in note(tree, "docs/x.md")


def test_dot_dot_through_a_missing_folder_is_resolved(tree):
    assert "the main session" in note(
        tree, tree / "backend" / "sub" / ".." / ".." / "x.md"
    )


def test_notebook_edit_reads_notebook_path(tree):
    assert "the main session" in note(tree, tree / "nb.ipynb", tool="NotebookEdit")


def test_ignores_the_main_session(tree):
    assert note(tree, tree / "CLAUDE.md", agent_id=None) == ""


def test_ignores_agents_with_no_ownership_entry(tree):
    assert note(tree, tree / "CLAUDE.md", kind="general-purpose") == ""


def test_ignores_files_outside_any_tree(tree, tmp_path_factory):
    outside = tmp_path_factory.mktemp("scratch") / "notes.md"
    assert note(tree, outside) == ""
