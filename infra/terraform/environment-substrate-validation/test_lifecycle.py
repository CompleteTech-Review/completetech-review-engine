#!/usr/bin/env python3
"""Pin each real resource's destroy protection against source counterfactuals."""

import pathlib
import sys

sys.dont_write_bytecode = True
from check_lifecycle import check, InvalidConfiguration, TARGETS

source = pathlib.Path(sys.argv[1]).read_text()
check(source)
count = 1
for kind, name in TARGETS:
    start = source.index(f'resource "{kind}" "{name}"')
    guard = source.index("prevent_destroy = true", start)
    for replacement, label in (("", "removed"), ("prevent_destroy = false", "false"),
                               ("# prevent_destroy = true\n", "hash commented"),
                               ("// prevent_destroy = true\n", "slash commented"),
                               ("/* prevent_destroy = true */", "block commented"),
                               ('note = "prevent_destroy = true"', "string spoof"),
                               ("prevent_destroy = true && false", "expression"),
                               ("precondition { prevent_destroy = true }", "nested")):
        changed = source[:guard] + source[guard:].replace("prevent_destroy = true", replacement, 1)
        try:
            check(changed)
        except InvalidConfiguration as exc:
            if f"{kind}.{name}" not in str(exc):
                raise SystemExit(f"{kind}.{name} {label}: rejected for wrong resource: {exc}")
        else:
            raise SystemExit(f"{kind}.{name} {label}: weakened lifecycle accepted")
        count += 1
    renamed = source.replace(f'resource "{kind}" "{name}"', f'resource "{kind}" "renamed"', 1)
    try:
        check(renamed)
    except InvalidConfiguration:
        count += 1
    else:
        raise SystemExit(f"{kind}.{name}: absent protected resource accepted")
print(f"Substrate lifecycle source checks: {count} passed")
