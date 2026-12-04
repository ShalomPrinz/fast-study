# Hook tests

Every hook lands with its tests, and every change to a hook's behaviour changes them in the same
commit. `tests/test_<hook>.py` (dashes become underscores) runs the hook as Claude Code does — through
`run.sh`, the JSON payload on stdin — usually on a throwaway git repo, and asserts its decision or
message. `test_coverage.py` fails when a hook has no test file of its own, or when `settings.json`
wires a hook that does not exist, or leaves one unwired. A hook that calls a slow tool (`eslint`,
`tsc`, `npm ci`) is tested on the paths that need none of it, or with a stub of it on `PATH`: its
skips, its guards and the block-then-downgrade loop. Only `test_format.py` runs a real tool, the
pinned ruff, through `uvx`. Run `uvx pytest .claude/hooks/tests -q`; CI runs it in `test.yml`.
