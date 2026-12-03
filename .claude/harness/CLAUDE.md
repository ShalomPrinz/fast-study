# CLAUDE.md — harness

## What this is

Agent tooling, not app code. It runs the real four services and the real SPA with every third party
replaced by a local fake, so an agent can develop against, verify, or debug real user flows without
a real key, a real account, MFA, or any traffic off loopback. Each harness root is a private stack
on its own ports, so several agents run side by side without sharing data. The `app-harness` skill
is the entry point, `/hunt-bugs` builds its wave on it, and nothing in the app imports it.

```bash
node .claude/harness/setup.mjs                 # build, launch, prove, then return; the stack keeps running
node .claude/harness/setup.mjs --harness DIR   # put the scratch root somewhere specific
node .claude/harness/setup.mjs --browsers main,other   # also one browser session per named tag
node .claude/harness/setup.mjs --harness DIR --down                          # stop that stack, exit
node .claude/harness/setup.mjs --harness DIR --restart <service> [ENV=val…]  # restart one service
node .claude/harness/setup.mjs --reseed        # fresh root only; on a live stack use `hb reseed`
node .claude/harness/setup.mjs --skip-pipeline-check   # skip the slowest self-check
```

## Docs

Read the relevant doc before changing that area, and update it in the same pass when a change makes it stale.

| Doc                                  | Covers                                                                                                   |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| [docs/STACK.md](docs/STACK.md)       | ports and the launch handshake, `setup.mjs` `--down`/`--restart`, the reseed baseline and the `hb-*` courses, the self-check guarantees |
| [docs/HB.md](docs/HB.md)             | every `hb` helper: `set`, `reseed`, `state`, `wall`, `lock`, `moodle-busy`, `download`, `kill`, `refused`, … |
| [docs/BROWSER.md](docs/BROWSER.md)   | `browser.mjs` sessions, `hb` browser actions, the HTTP routes, the DOM timeline, offline and network isolation |
| [docs/FAKES.md](docs/FAKES.md)       | what is faked and how, the two shims, auto/'s browsers, the Moodle login, captcha, zoom, videostream      |
| [docs/FAILURES.md](docs/FAILURES.md) | forcing provider and site failures through `/control`, the failure rows, materials, assignments, Gemini uploads, summary figures, inspecting a PDF |
| [docs/TESTS.md](docs/TESTS.md)       | the harness's own unit tests, the e2e specs, what earns a spec, shared fixtures, CI                       |
| [docs/SHOWCASE.md](docs/SHOWCASE.md) | the screenshot dataset and `showcase/capture.mjs`                                                         |

## Rules

- **Nothing a run shows you is real.** Transcripts, summaries, downloads, course listings and Drive
  uploads are fixtures. A conclusion about how the app behaves against a real provider, a real lecture
  site or real data cannot be drawn from here.
- `setup.mjs` is a plain foreground command: it returns once the stack is ready, so never run it in the background ([docs/STACK.md](docs/STACK.md)).
- Never write your own browser driver; start sessions through the harness so `--down` stops them ([docs/BROWSER.md](docs/BROWSER.md)).
- No production file is edited for the fakes, and none may be ([docs/FAKES.md](docs/FAKES.md)).
- A fake's control logic lives in a side-effect-free sibling module so `tests/` imports it without a port ([docs/TESTS.md](docs/TESTS.md)).

## Blind spots

The Electron shell and the installer (this is the dev stack), real provider behaviour and real
quota accounting, a real site's SSO and MFA pages (the fake `launch.php` redirects at once), the
zoom login, the real zoom player (its captcha, two-clip shares, a share that never shows a player), a videostream
`.mp4` hosted on the Moodle site itself (auto/'s proxied path; the fake's is off-site, as BIU's), and Google Drive's own semantics beyond create/update.
