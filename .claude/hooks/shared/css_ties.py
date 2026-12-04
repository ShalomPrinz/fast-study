"""Prints each selector that sets one property in two frontend stylesheets: a tie only source order decides.

Usage: python3 css_ties.py <src dir>; the rule is in frontend/docs/ARCHITECTURE.md §Styling."""

import re
import sys
from collections import defaultdict
from pathlib import Path


def rules(text, context=()):
    """Yields (at-rule context, selector, property) for every declaration in a stylesheet."""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    i, n = 0, len(text)
    start = 0
    while i < n:
        c = text[i]
        if c == "{":
            prelude = " ".join(text[start:i].split())
            depth, j = 1, i + 1
            while j < n and depth:
                depth += {"{": 1, "}": -1}.get(text[j], 0)
                j += 1
            body = text[i + 1 : j - 1]
            if prelude.startswith("@"):
                # Keyframe stops are not selectors, so a shared animation name proves nothing.
                if not prelude.startswith(("@keyframes", "@font-face")):
                    yield from rules(body, context + (prelude,))
            else:
                props = {
                    d.split(":", 1)[0].strip() for d in body.split(";") if ":" in d
                }
                for sel in re.split(r",(?![^()]*\))", prelude):
                    for prop in props:
                        if prop and "{" not in prop:
                            yield context, " ".join(sel.split()), prop
            i, start = j, j
        elif c in ";}":
            i += 1
            start = i
        else:
            i += 1


def main(src):
    seen = defaultdict(set)
    for css in sorted(Path(src).rglob("*.css")):
        if "node_modules" in css.parts:
            continue
        for key in rules(css.read_text(encoding="utf-8")):
            seen[key].add(css.relative_to(src).as_posix())
    for (context, sel, prop), files in sorted(seen.items()):
        if len(files) > 1:
            where = f" in {' '.join(context)}" if context else ""
            print(f"{sel} {{ {prop} }}{where}: {', '.join(sorted(files))}")


if __name__ == "__main__":
    main(sys.argv[1])
