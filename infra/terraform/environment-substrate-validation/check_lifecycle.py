#!/usr/bin/env python3
"""Require the four substrate lifecycle guards, without state/provider operations."""

import importlib.util
import pathlib
import sys

sys.dont_write_bytecode = True
# Reuse the comment/string-aware HCL scanner already exercised by queue validation.
scanner_path = pathlib.Path(__file__).parents[1] / "webhook-queue-validation/check_lifecycle.py"
spec = importlib.util.spec_from_file_location("queue_lifecycle_scanner", scanner_path)
scanner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scanner)
InvalidConfiguration = scanner.InvalidConfiguration
TARGETS = (("aws_vpc", "environment"), ("aws_kms_key", "data"),
           ("aws_db_instance", "database"), ("aws_s3_bucket", "evidence"))


def check(source):
    items = scanner.tokens(source)
    found = {target: 0 for target in TARGETS}
    for header, start, end in scanner.blocks(items):
        for kind, name in found:
            if header == ["resource", f'"{kind}"', f'"{name}"']:
                found[(kind, name)] += 1
                lifecycle = [(a, b) for h, a, b in scanner.blocks(items, start, end)
                             if h == ["lifecycle"]]
                if len(lifecycle) != 1 or not scanner.guarded(items, *lifecycle[0]):
                    raise InvalidConfiguration(f"missing literal prevent_destroy on {kind}.{name}")
    for target, count in found.items():
        if count != 1:
            raise InvalidConfiguration(f"expected exactly one {'.'.join(target)} resource")


def main():
    try:
        check(pathlib.Path(sys.argv[1]).read_text())
    except (InvalidConfiguration, OSError, IndexError) as exc:
        print(f"substrate lifecycle check failed: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
