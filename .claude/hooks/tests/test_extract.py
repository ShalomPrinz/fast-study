import json

import pytest
from conftest import run_hook


@pytest.fixture
def changed_source(repo):
    src = repo / "frontend" / "src"
    src.mkdir(parents=True)
    (src / "a.tsx").write_text("export const A = 1\n")
    return repo


def extract(repo, env, kind):
    p = run_hook(
        "extract.sh",
        {"cwd": str(repo), "session_id": "s1", "agent_type": kind},
        env=env,
    )
    return p.returncode, json.loads(p.stdout)["systemMessage"] if p.stdout else p.stderr


def test_runs_for_frontend_dev_only(changed_source, tmpdir_env):
    assert extract(changed_source, tmpdir_env, "backend-dev") == (0, "extract -")


def test_skips_frontend_dev_without_a_source_change(repo, tmpdir_env):
    assert extract(repo, tmpdir_env, "frontend-dev") == (0, "extract -")


def test_blocks_frontend_dev_when_extract_fails(changed_source, tmpdir_env):
    # No package.json in the throwaway tree, so `npm run extract` fails and the hook says so.
    code, out = extract(changed_source, tmpdir_env, "frontend-dev")
    assert code == 2 and "npm run extract failed" in out
