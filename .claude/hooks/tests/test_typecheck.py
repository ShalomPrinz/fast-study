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
    (repo / "frontend" / "node_modules").mkdir(parents=True)
    (repo / "frontend" / "a.ts").write_text("export const a = 1\n")
    assert typecheck() == (0, "typecheck ✓")
    assert typecheck() == (0, "typecheck ✓ (unchanged)")
    (repo / "frontend" / "a.ts").write_text("export const a = 2\n")
    code, out = typecheck(npx_exit=1)
    assert code == 2 and "stub-tsc-output" in out


@pytest.mark.parametrize("shared", ["types.ts", "generated/backend.ts"])
def test_checks_mobile_and_reruns_it_when_the_shared_frontend_types_change(
    repo, typecheck, shared
):
    (repo / "mobile" / "node_modules").mkdir(parents=True)
    (repo / "mobile" / "a.ts").write_text("export const a = 1\n")
    assert typecheck() == (0, "typecheck ✓")
    assert typecheck() == (0, "typecheck ✓ (unchanged)")
    # mobile/ imports types.ts type-only and it re-exports generated/, so a change to either reaches its tsc.
    (repo / "frontend" / "src" / "generated").mkdir(parents=True)
    (repo / "frontend" / "node_modules").mkdir()
    (repo / "frontend" / "src" / shared).write_text("export type T = 1\n")
    code, out = typecheck(npx_exit=1)
    assert code == 2 and "[frontend]" in out and "[mobile]" in out


@pytest.mark.parametrize("shared", ["types.ts", "generated/backend.ts"])
def test_a_shared_type_change_alone_checks_both_packages(repo, typecheck, shared):
    (repo / "mobile" / "node_modules").mkdir(parents=True)
    (repo / "frontend" / "node_modules").mkdir(parents=True)
    (repo / "frontend" / "src" / "generated").mkdir(parents=True)
    (repo / "frontend" / "src" / shared).write_text("export type T = 1\n")
    code, out = typecheck(npx_exit=1)
    assert code == 2 and "[frontend]" in out and "[mobile]" in out


def test_skips_a_package_with_no_install(repo, typecheck):
    (repo / "mobile").mkdir()
    (repo / "mobile" / "a.ts").write_text("export const a = 1\n")
    assert typecheck(npx_exit=1) == (0, "typecheck - (skipped mobile: no node_modules)")
