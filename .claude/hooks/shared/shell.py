import os
import re
import shlex

# Characters that end a simple command or open a redirection; a backtick opens a substitution.
OPS = "();<>|&\n`"
SHELLS = {"sh", "bash", "zsh", "dash"}
GLOBAL_VALUED = {"-C", "-c", "--git-dir", "--work-tree", "--namespace"}


HEREDOC = re.compile(r"(?<!<)<<-?\s*(['\"]?)([A-Za-z_]\w*)\1")


def _drop_heredocs(cmd):
    # A heredoc body is data on stdin, not commands, and its stray apostrophes would defeat shlex; a `<<`
    # whose terminator line never comes was no heredoc (`"a <<X"`, `$((x<<y))`), so nothing is dropped.
    out, ends = [], []
    for line in cmd.split("\n"):
        if ends:
            if line.strip() == ends[0]:
                ends.pop(0)
            continue
        out.append(line)
        ends += [m[2] for m in HEREDOC.finditer(line)]
    return cmd if ends else "\n".join(out)


def _split(cmd):
    lex = shlex.shlex(_drop_heredocs(cmd), posix=True, punctuation_chars=OPS)
    lex.whitespace = " \t\r"
    lex.whitespace_split = True
    words, redirect = [], False
    for tok in lex:
        if redirect:
            # The redirection's target (`1` in `2>&1`, a file, a heredoc tag).
            redirect = False
        elif tok and set(tok) <= set(OPS):
            # shlex glues a punctuation run into one token (`;>`, `>&`), so a token can both end
            # a command and open a redirection; `<(`/`>(` start a subshell, not a redirection.
            if set(tok) & set(";|()\n`") or "&&" in tok or tok == "&":
                yield words
                words = []
            if ("<" in tok or ">" in tok) and "(" not in tok:
                redirect = True
                if words and words[-1].isdigit():
                    words.pop()  # the fd number in `2>`
        else:
            words.append(tok)
    yield words


def commands(cmd):
    # Quote-aware word lists of each simple command, `VAR=x` prefixes dropped and `sh -c` bodies split in turn;
    # raises ValueError on text shlex cannot parse (an unbalanced quote, say in a heredoc body).
    out = []
    for words in _split(cmd):
        while words and re.fullmatch(r"\w+=.*", words[0]):
            words = words[1:]
        if not words:
            continue
        flag = next(
            (i for i, w in enumerate(words[1:], 1) if re.fullmatch(r"-\w*c\w*", w)),
            None,
        )
        if os.path.basename(words[0]) in SHELLS and flag and flag + 1 < len(words):
            out += commands(words[flag + 1])
        else:
            out.append(words)
    return out


def git(words):
    """`(dir, subcommand, args)` for a git command, `dir` being its `-C` path or None; None for any other command."""
    if not words or os.path.basename(words[0]) != "git":
        return None
    i, d = 1, None
    while i < len(words) and words[i].startswith("-"):
        if words[i] == "-C" and i + 1 < len(words):
            d = os.path.join(d or "", words[i + 1])
        i += 2 if words[i] in GLOBAL_VALUED else 1
    return d, (words[i] if i < len(words) else None), words[i + 1 :]
