#!/usr/bin/env python3
"""Generate/check an OFFLINE proposal; never read credentials or contact GitHub."""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / ".github/rulesets/main-protection.json"
CANDIDATE = ROOT / "docs/operations/main-review-policy-candidate.json"
# Pin the committed evidence, including formatting. Any source evolution requires
# explicit review of this tool and its proposal; never silently rebase protections.
SOURCE_SHA256 = "755df88af3822baa49eea4cc5339680ef362eeede9bb4bbf68dbb32382f006ed"
CHECKS = {
    "Lint, typecheck, test, build",
    "Analyze TypeScript (typescript)",
    "Workflow lint",
    "Database migrations",
}
CHANGES = {
    "required_approving_review_count": (0, 1),
    "require_code_owner_review": (False, True),
    "require_last_push_approval": (False, True),
    "required_review_thread_resolution": (False, True),
}


class PolicyError(ValueError):
    """The source or candidate cannot safely be used for this proposal."""


def require(condition: bool, message: str) -> None:
    if not condition:
        raise PolicyError(message)


def unique_object(pairs: list[tuple[str, object]]) -> dict:
    result = {}
    for key, value in pairs:
        require(key not in result, f"duplicate JSON key: {key}")
        result[key] = value
    return result


def load(text: str) -> dict:
    def invalid_constant(value: str) -> None:
        raise PolicyError(f"invalid JSON constant: {value}")

    try:
        data = json.loads(text, object_pairs_hook=unique_object, parse_constant=invalid_constant)
    except json.JSONDecodeError as error:
        raise PolicyError(f"invalid JSON: {error}") from error
    require(isinstance(data, dict), "policy must be an object")
    return data


def source_rules(data: dict) -> dict:
    require(data.get("name") == "main-protection", "unexpected ruleset name")
    require(data.get("target") == "branch", "source must target branches")
    require(data.get("enforcement") == "active", "source must be active")
    require(data.get("bypass_actors") == [], "source must explicitly forbid bypass")
    require(data.get("conditions") == {"ref_name": {"include": ["~DEFAULT_BRANCH"], "exclude": []}},
            "source must protect the default branch without exclusions")
    rules = data.get("rules")
    require(isinstance(rules, list), "rules must be an array")
    indexed = {}
    for rule in rules:
        require(isinstance(rule, dict) and isinstance(rule.get("type"), str), "malformed rule")
        kind = rule["type"]
        require(kind not in indexed, f"duplicate rule: {kind}")
        indexed[kind] = rule
    require(set(indexed) == {"deletion", "non_fast_forward", "required_linear_history",
                             "pull_request", "required_status_checks"}, "unexpected or missing rule types")
    for kind in ("pull_request", "required_status_checks"):
        require(isinstance(indexed[kind].get("parameters"), dict), f"malformed {kind} parameters")
    pr = indexed["pull_request"]["parameters"]
    require(pr.get("dismiss_stale_reviews_on_push") is True, "stale reviews must be dismissed")
    for key, (old, _) in CHANGES.items():
        require(type(pr.get(key)) is type(old) and pr[key] == old, f"unexpected source {key}")
    checks = indexed["required_status_checks"]["parameters"]
    require(checks.get("strict_required_status_checks_policy") is True, "strict updates are required")
    contexts = checks.get("required_status_checks")
    require(isinstance(contexts, list), "required checks must be an array")
    require(all(isinstance(item, dict) and isinstance(item.get("context"), str) for item in contexts),
            "malformed required check")
    names = [item["context"] for item in contexts]
    require(len(names) == len(CHECKS) and set(names) == CHECKS, "required checks differ or are duplicated")
    return indexed


def generate(source: bytes) -> bytes:
    text = source.decode("utf-8")
    source_rules(load(text))
    require(hashlib.sha256(source).hexdigest() == SOURCE_SHA256,
            "source differs from pinned committed evidence; review before regenerating")
    # With the exact source pinned, replace only the four reviewed scalar values.
    # Preserve every other byte, including all unrelated parameters and check names.
    for key, (old, new) in CHANGES.items():
        before = f'"{key}": {json.dumps(old)}'
        require(text.count(before) == 1, f"ambiguous replacement: {key}")
        text = text.replace(before, f'"{key}": {json.dumps(new)}', 1)
    return text.encode("utf-8")


def check(source: bytes, candidate: bytes) -> None:
    expected = generate(source)
    actual = load(candidate.decode("utf-8"))
    # Canonical JSON also distinguishes booleans from integers (Python == does not).
    require(json.dumps(actual, sort_keys=True) == json.dumps(load(expected.decode("utf-8")), sort_keys=True),
            "candidate has unexpected differences; only the four review changes are allowed")
    require(candidate == expected, "candidate formatting differs from deterministic generation")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("generate", "check"))
    parser.add_argument("--source", type=Path, default=SOURCE)
    parser.add_argument("--candidate", type=Path, default=CANDIDATE, help="read-only input for check")
    args = parser.parse_args()
    try:
        source = args.source.read_bytes()
        if args.command == "generate":
            sys.stdout.buffer.write(generate(source))
        else:
            check(source, args.candidate.read_bytes())
            print("OK: offline proposed candidate only; live enforcement is unverified")
    except (OSError, UnicodeError, PolicyError) as error:
        print(f"FAIL: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
