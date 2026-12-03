---
name: handoff
description: Write a task — a new one, or the rest of the work in this session — into a self-contained prompt-<name>.md at the repo root that a fresh session can start from cold. Use when the user asks for a prompt file, a handoff, or to write a task up for another session.
---

The file is the next session's only context: it starts cold, with the root `CLAUDE.md` and the prompt file and nothing else. Write in plain words, with paths rather than explanations of the code.

## 1. Scope it

The task is what the user named: their words in this request, or the work this session has left. Read the code it lands in until you can name the files, functions and current behaviour it touches; a handoff written from memory of the conversation drifts from the tree.

Default to one file. Split only when the task holds changes that touch unrelated parts of the codebase or differ in type (bug fix, feature, refactor), and say in each which other it depends on.

If an architecture or product decision is still open, do not decide it in the file: ask the user now, and put what stays unanswered under **Open questions** for the next session to ask.

## 2. Write it

Name it `prompt-<what-it-does>.md` in kebab-case at the repo root (git-ignored): `prompt-fix-end-date-reactivity.md`, never `prompt-001.md` or `prompt-feature.md`. Follow this structure; drop an optional section with nothing in it.

```
## <short title naming the outcome>

**Type:** Feature | Bugfix | Refactor | UI | Infrastructure | Tests
**Depends on:** <prompt file> (optional)
**Where the work lives:** (optional — omit for plain local work in the main checkout) one of:
  - cloud, continuing pushed work: "Continue on `claude/<kebab-slug>`: `git remote set-branches --add origin claude/<kebab-slug> && git fetch origin claude/<kebab-slug> && git switch claude/<kebab-slug>`, commit there and push to it." (naming the branch is what lets docs/CLOUD.md allow the switch and the push)
  - a worktree that exists: "Work in `<worktree path>` on branch `<snake_slug>`."
  - a new worktree: "Invoke the `worktree` skill and follow it before anything else. Your slug is `<snake_slug>`", plus "base ref `origin/<branch>`" when it continues a pushed branch

**User Raw Description:**
> The user's own words for this task, verbatim, never paraphrased. For a handoff, every request of theirs that still applies.

**Context:**
> The starting state: the files, functions and data the task touches, and what each does now. Enough that the next session needs no conversation to understand it.

**Done so far:** (optional — a handoff of work in progress)
| Commit | What |

**Decisions made:** (optional)
> Each choice the user already made, with the options they turned down, so the next session does not reopen them.

**Goal:**
One sentence: the end state.

**Implementation Notes:**
> Ordered steps with file paths: what to reuse, what to replace, which subagent owns each path, the rule in a CLAUDE.md or docs/ page that applies and why. Name a trap you hit and how to avoid it.

**Open questions:** (optional)
> Each decision still the user's, with the options and your recommendation. The next session asks these before implementing what they block.

**Out of Scope:** (optional)
> What not to do, including what the user mentioned or declined.

**Deliverables:**
- Each concrete outcome that must hold when done
- Tests for new logic, and the command that runs them
- Committed per the `git-commit` skill (and pushed, in a cloud session)
```

## 3. Hand it over

Print one line per file: name, type, depends on, a one-line summary. In a cloud session the container is thrown away, so also send each file with `SendUserFile`. Then stop: do not start the task.
