import hashlib

from conftest import run_hook


def test_does_nothing_outside_a_cloud_session(repo):
    p = run_hook("cloud-install.sh", {}, env={"CLAUDE_PROJECT_DIR": str(repo)})
    assert (p.returncode, p.stdout) == (0, "")


def test_skips_a_matching_lockfile_and_names_a_failed_install(repo):
    # Each npm package carries a stamp of its lockfile, so npm ci is skipped; backend/ and
    # database/ hold no uv project, so their sync fails and the hook names it without failing.
    for d in (repo, repo / "frontend", repo / "downloader", repo / "mobile"):
        (d / "node_modules").mkdir(parents=True)
        (d / "package-lock.json").write_text("{}\n")
        stamp = hashlib.sha256(b"{}\n").hexdigest()
        (d / "node_modules" / ".cloud-lock-hash").write_text(stamp)
    for d in ("backend", "database"):
        (repo / d).mkdir()
    p = run_hook(
        "cloud-install.sh",
        {},
        env={"CLAUDE_CODE_REMOTE": "true", "CLAUDE_PROJECT_DIR": str(repo)},
    )
    assert p.returncode == 0
    assert p.stdout.strip() == (
        "Cloud install failed: uv sync in backend uv sync in database. "
        "Rerun it before relying on lint, tests or the harness."
    )
