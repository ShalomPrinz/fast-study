import json
import os

import pytest
from conftest import run_hook


@pytest.fixture
def typecheck(repo, tmpdir_env, tmp_path):
    """Runs typecheck.sh with a stub `npx` on PATH whose exit code the test sets, so no tsc is needed."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()

    def run(npx_exit=0):
        (bin_dir / "npx").write_text(
            f"#!/bin/sh\necho stub-tsc-output\nexit {npx_exit}\n"
        )
        (bin_dir / "npx").chmod(0o755)
        env = {**tmpdir_env, "PATH": f"{bin_dir}:{os.environ['PATH']}"}
        p = run_hook("typecheck.sh", {"cwd": str(repo), "session_id": "s1"}, env=env)
        return p.returncode, json.loads(p.stdout)[
            "systemMessage"
        ] if p.stdout else p.stderr

    return run


def test_skips_when_no_frontend_typescript_changed(repo, typecheck):
    (repo / "backend").mkdir()
    (repo / "backend" / "a.ts").write_text("const x: number = 'no'\n")
    (repo / "frontend").mkdir()
    (repo / "frontend" / "notes.md").write_text("x\n")
    assert typecheck() == (0, "typecheck -")


def test_checks_a_frontend_change_then_skips_the_same_inputs(repo, typecheck):
    (repo / "frontend").mkdir()
    (repo / "frontend" / "a.ts").write_text("export const a = 1\n")
    assert typecheck() == (0, "typecheck ✓")
    assert typecheck() == (0, "typecheck ✓ (unchanged)")
    (repo / "frontend" / "a.ts").write_text("export const a = 2\n")
    code, out = typecheck(npx_exit=1)
    assert code == 2 and "stub-tsc-output" in out
