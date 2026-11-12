#!/usr/bin/env python3
"""Check the two queue lifecycle guards without reading state or invoking a provider."""

import pathlib
import re
import sys


class InvalidConfiguration(ValueError):
    pass


def tokens(source):
    """Tokenize enough HCL structure to ignore comments and quoted strings safely."""
    result = []
    i = 0
    while i < len(source):
        c = source[i]
        if c in " \t\r":
            i += 1
        elif c == "\n":
            result.append("\n")
            i += 1
        elif c == "#" or source.startswith("//", i):
            end = source.find("\n", i)
            i = len(source) if end < 0 else end
        elif source.startswith("/*", i):
            end = source.find("*/", i + 2)
            if end < 0:
                raise InvalidConfiguration("unterminated block comment")
            result.extend("\n" for c in source[i : end + 2] if c == "\n")
            i = end + 2
        elif c == '"':
            start = i
            i += 1
            while i < len(source) and source[i] != '"':
                if source[i] == "\\":
                    i += 1
                i += 1
            if i >= len(source):
                raise InvalidConfiguration("unterminated string")
            result.append(source[start : i + 1])
            i += 1
        elif source.startswith("<<", i):
            # Heredocs are not needed in this module; do not guess their boundaries.
            raise InvalidConfiguration("heredocs are not supported by lifecycle check")
        else:
            match = re.match(r"[A-Za-z_][A-Za-z0-9_-]*", source[i:])
            if match:
                result.append(match.group())
                i += len(match.group())
            else:
                result.append(c)
                i += 1
    return result


def blocks(items, start=0, end=None):
    """Yield block headers and brace-balanced bodies directly inside a scope."""
    end = len(items) if end is None else end
    header = []
    i = start
    while i < end:
        token = items[i]
        if token == "\n":
            header = []
        elif token == "{":
            depth = 1
            j = i + 1
            while j < end and depth:
                if items[j] == "{":
                    depth += 1
                elif items[j] == "}":
                    depth -= 1
                j += 1
            if depth:
                raise InvalidConfiguration("unbalanced braces")
            yield header, i + 1, j - 1
            header = []
            i = j - 1
        elif token == "}":
            raise InvalidConfiguration("unexpected closing brace")
        else:
            header.append(token)
        i += 1


def guarded(items, start, end):
    """Require a literal true assignment at lifecycle's top level."""
    depth = 0
    assignments = []
    i = start
    while i < end:
        token = items[i]
        if token == "{":
            depth += 1
        elif token == "}":
            depth -= 1
        elif depth == 0 and token == "prevent_destroy":
            previous = items[i - 1] if i > start else "\n"
            if previous != "\n":
                raise InvalidConfiguration("invalid prevent_destroy placement")
            assignments.append(items[i + 1 : i + 3] == ["=", "true"] and (i + 3 == end or items[i + 3] == "\n"))
        i += 1
    return assignments == [True]


def check(source):
    items = tokens(source)
    found = {"source": 0, "dlq": 0}
    for header, start, end in blocks(items):
        for name in found:
            if header == ["resource", '"aws_sqs_queue"', f'"{name}"']:
                found[name] += 1
                lifecycle = [(a, b) for h, a, b in blocks(items, start, end) if h == ["lifecycle"]]
                if len(lifecycle) != 1 or not guarded(items, *lifecycle[0]):
                    raise InvalidConfiguration(f"missing prevent_destroy on {name}")
    if any(count != 1 for count in found.values()):
        raise InvalidConfiguration("expected exactly one source and DLQ resource")


def main():
    try:
        check(pathlib.Path(sys.argv[1]).read_text())
    except (InvalidConfiguration, OSError, IndexError) as exc:
        print(f"lifecycle check failed: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
