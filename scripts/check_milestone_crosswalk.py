#!/usr/bin/env python3
"""Check the offline §36 crosswalk for M0–M7 against the planning manifest.

Usage:
    python3 scripts/check_milestone_crosswalk.py --spec section-36.json \
        --evidence milestone-evidence.json

The spec index names version "1.2", section 36, source_file (a UTF-8 §36
excerpt, relative to the index if needed), source_sha256, and a gates array
with one {milestone, gate_id, line} row per milestone. Line numbers are
1-based in the excerpt. The evidence file has a gates array with one
{milestone, gate_id, links} row per milestone.

This checks local bindings and URL syntax. Source provenance, link contents,
gate completion and approval require independent evidence.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from ctr_plan import ManifestError, load_manifest, validate_manifest

MILESTONES = tuple(f"M{number}" for number in range(8))
GATE_FEATURE = "CTR-E01-F08"
SHA256 = re.compile(r"[0-9a-f]{64}")
HOST_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


class CrosswalkError(Exception):
    """An input failed crosswalk validation."""


class CrosswalkHold(Exception):
    """A required local input has not been supplied."""


def read_input(path: Path, label: str) -> bytes:
    try:
        return path.read_bytes()
    except FileNotFoundError as exc:
        raise CrosswalkHold(f"{label} is missing at {path}") from exc
    except OSError as exc:
        raise CrosswalkError(f"cannot read {label} at {path} ({exc.strerror})") from exc


def unique_fields(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    fields = {}
    for field, value in pairs:
        if field in fields:
            raise CrosswalkError(f"duplicate JSON field {field!r}")
        fields[field] = value
    return fields


def load_input(path: Path, label: str) -> dict[str, Any]:
    raw = read_input(path, label)
    try:
        data = json.loads(raw, object_pairs_hook=unique_fields)
    except (ValueError, CrosswalkError) as exc:
        raise CrosswalkError(f"{label} has invalid JSON ({exc})") from exc
    if not isinstance(data, dict):
        raise CrosswalkError(f"{label} must be a JSON object")
    return data


def manifest_gate_ids(path: Path) -> dict[str, str]:
    manifest = load_manifest(path)
    gates = manifest.get("gates")
    if not isinstance(gates, dict) or set(gates) != set(MILESTONES):
        raise CrosswalkError("the manifest must define exactly M0–M7 in gates")
    if any(not isinstance(gate_id, str) or not gate_id.strip() for gate_id in gates.values()):
        raise CrosswalkError("the manifest must use nonempty gate IDs")
    if len(set(gates.values())) != len(gates):
        raise CrosswalkError("the manifest reuses a gate ID")
    errors = validate_manifest(manifest)
    if errors:
        raise CrosswalkError(f"invalid planning manifest ({errors[0]})")

    items = {item["key"]: item for item in manifest["items"]}
    for milestone, gate_id in gates.items():
        item = items[gate_id]
        refs = item.get("spec")
        if (
            item.get("parent") != GATE_FEATURE
            or not isinstance(refs, list)
            or "§36" not in refs
            or f"§36 {milestone}" not in refs
        ):
            raise CrosswalkError(
                f"{milestone} gate {gate_id} must be a {GATE_FEATURE} task traced to §36 {milestone}"
            )
    return gates


def gate_rows(
    data: dict[str, Any], expected: dict[str, str], label: str
) -> dict[str, dict[str, Any]]:
    rows = data.get("gates")
    if not isinstance(rows, list):
        raise CrosswalkError(f"{label} must contain a gates array")

    indexed = {}
    gate_ids: set[str] = set()
    for number, row in enumerate(rows, 1):
        if not isinstance(row, dict):
            raise CrosswalkError(f"{label} gate row {number} must be an object")
        milestone = row.get("milestone")
        gate_id = row.get("gate_id")
        if milestone not in MILESTONES:
            raise CrosswalkError(f"{label} gate row {number} has an unknown milestone")
        if not isinstance(gate_id, str) or not gate_id.strip():
            raise CrosswalkError(f"{label} gate row {number} needs a nonempty gate ID")
        if milestone in indexed:
            raise CrosswalkError(f"{label} repeats milestone {milestone}")
        if gate_id in gate_ids:
            raise CrosswalkError(f"{label} reuses gate ID {gate_id!r}")
        indexed[milestone] = row
        gate_ids.add(gate_id)

    missing = [milestone for milestone in MILESTONES if milestone not in indexed]
    if missing:
        raise CrosswalkError(f"{label} lacks rows for {', '.join(missing)}")
    for milestone, gate_id in expected.items():
        if indexed[milestone]["gate_id"] != gate_id:
            raise CrosswalkError(f"{label} {milestone} must use manifest gate ID {gate_id}")
    return indexed


def read_spec(path: Path | None) -> tuple[dict[str, Any], list[str]]:
    if path is None:
        raise CrosswalkHold("supply Product Spec v1.2 §36 and its local index via --spec")
    spec = load_input(path, "specification index")
    if spec.get("version") != "1.2" or spec.get("section") != 36:
        raise CrosswalkError("the specification index must name Product Spec v1.2 §36")

    source = spec.get("source_file")
    if source is None or isinstance(source, str) and not source.strip():
        raise CrosswalkHold("the specification index needs a local Product Spec v1.2 §36 excerpt")
    if not isinstance(source, str) or "\0" in source:
        raise CrosswalkError("specification source_file must be a local file path")
    content = read_input(path.parent / source, "Product Spec v1.2 §36 excerpt")
    if not content.strip():
        raise CrosswalkHold("the Product Spec v1.2 §36 excerpt is empty")

    expected_digest = spec.get("source_sha256")
    if not isinstance(expected_digest, str) or not SHA256.fullmatch(expected_digest):
        raise CrosswalkError("the specification index needs a lowercase SHA-256 digest")
    if hashlib.sha256(content).hexdigest() != expected_digest:
        raise CrosswalkError("the specification excerpt does not match source_sha256")
    try:
        lines = content.decode("utf-8").splitlines()
    except UnicodeError as exc:
        raise CrosswalkError("the specification excerpt must be UTF-8 text") from exc
    if not any(line.strip() for line in lines):
        raise CrosswalkHold("the Product Spec v1.2 §36 excerpt is empty")
    return spec, lines


def validate_spec_lines(rows: dict[str, dict[str, Any]], lines: list[str]) -> None:
    used_lines: set[int] = set()
    for milestone, row in rows.items():
        line = row.get("line")
        if type(line) is not int or not 1 <= line <= len(lines):
            raise CrosswalkError(f"specification {milestone} must name an existing source line")
        if line in used_lines:
            raise CrosswalkError(f"specification {milestone} reuses source line {line}")
        if not re.search(rf"\b{milestone}\b", lines[line - 1]):
            raise CrosswalkError(f"specification line {line} does not reference {milestone}")
        used_lines.add(line)


def is_evidence_url(value: Any) -> bool:
    if not isinstance(value, str) or re.search(r"[\s\x00-\x1f\x7f\\]|%(?![0-9a-fA-F]{2})", value):
        return False
    try:
        url = urlsplit(value)
        # Access port to validate an explicitly supplied port.
        port = url.port
    except ValueError:
        return False
    if (
        url.scheme != "https"
        or url.hostname is None
        or url.username is not None
        or not url.path.strip("/")
        or port == 0
    ):
        return False
    return all(
        HOST_LABEL.fullmatch(label)
        for label in url.hostname.removesuffix(".").split(".")
    )


def evidence_counts(path: Path | None, gates: dict[str, str]) -> dict[str, int]:
    if path is None:
        raise CrosswalkHold("supply milestone evidence links via --evidence")
    counts = {}
    rows = gate_rows(load_input(path, "evidence index"), gates, "evidence")
    for milestone, row in rows.items():
        links = row.get("links")
        if not isinstance(links, list) or not links:
            raise CrosswalkError(f"evidence {milestone} needs at least one link")
        for number, link in enumerate(links, 1):
            if not is_evidence_url(link):
                raise CrosswalkError(
                    f"evidence {milestone} link {number} must be an absolute HTTPS resource URL"
                )
        if len(set(links)) != len(links):
            raise CrosswalkError(f"evidence {milestone} repeats an evidence link")
        counts[milestone] = len(links)
    return counts


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--manifest", type=Path, default=Path("planning/manifest.yaml"))
    parser.add_argument("--spec", type=Path, help="local Product Spec v1.2 §36 index")
    parser.add_argument("--evidence", type=Path, help="local evidence-links index")
    args = parser.parse_args(argv)

    try:
        spec, lines = read_spec(args.spec)
        gates = manifest_gate_ids(args.manifest)
        rows = gate_rows(spec, gates, "specification")
        validate_spec_lines(rows, lines)
        counts = evidence_counts(args.evidence, gates)
    except CrosswalkHold as exc:
        print(f"HOLD - {exc}", file=sys.stderr)
        return 3
    except (CrosswalkError, ManifestError) as exc:
        print(f"INVALID - {exc}", file=sys.stderr)
        return 1

    print("Valid crosswalk structure for Product Spec v1.2 §36 (8 milestones)")
    print(f"Specification excerpt SHA-256 {spec['source_sha256']}")
    for milestone in MILESTONES:
        print(
            f"{milestone} {gates[milestone]} | §36 excerpt line {rows[milestone]['line']} "
            f"| {counts[milestone]} evidence link(s)"
        )
    print("Source provenance, evidence contents and approval require independent verification.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
