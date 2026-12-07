#!/usr/bin/env python3
"""Report dated installation aggregates offline; never fetch or publish data."""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import date, timedelta
from pathlib import Path

TARGET = 100  # Planning target from #859, not a statement of Marketplace policy.
MIN_DATE = date(2000, 1, 1)
MAX_DATE = date(2099, 12, 31)
MAX_BYTES = 1_048_576
MAX_COUNT = 1_000_000
MAX_OBSERVATIONS = 5200
WINDOW = 5


class InputError(ValueError):
    """Invalid aggregate input; messages deliberately omit supplied values."""


class SanitizedArgumentParser(argparse.ArgumentParser):
    """Reject malformed command lines without echoing supplied values or paths."""

    def error(self, _message: str) -> None:
        self.exit(2, "error: invalid command-line arguments; use --help for usage\n")


def parse_date(value: object) -> date:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise InputError("dates must use YYYY-MM-DD")
    try:
        parsed = date.fromisoformat(value)
    except ValueError:
        raise InputError("invalid calendar date") from None
    if not MIN_DATE <= parsed <= MAX_DATE:
        raise InputError("dates must fall within 2000-01-01 through 2099-12-31")
    return parsed


def unique_keys(pairs: list[tuple[str, object]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise InputError("duplicate JSON object key")
        result[key] = value
    return result


def reject_constant(_value: str) -> None:
    raise InputError("non-finite JSON numbers are not allowed")


def load_observations(path: Path, as_of: date) -> tuple[str, list[tuple[date, int]]]:
    with path.open("rb") as handle:
        raw = handle.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise InputError("input exceeds 1 MiB")
    try:
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_keys, parse_constant=reject_constant)
    except (UnicodeError, ValueError, RecursionError) as error:
        if isinstance(error, InputError):
            raise
        raise InputError("input must be valid UTF-8 JSON") from None
    if not isinstance(data, dict) or set(data) != {"kind", "observations"}:
        raise InputError("root must contain only kind and observations")
    if data["kind"] not in ("synthetic", "observed"):
        raise InputError("kind must be synthetic or observed")
    rows = data["observations"]
    if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_OBSERVATIONS:
        raise InputError("observations must contain 1 through 5200 rows")
    observations = []
    seen = set()
    for row in rows:
        if not isinstance(row, dict) or set(row) != {"date", "count"}:
            raise InputError("each observation must contain only date and count")
        observed_date = parse_date(row["date"])
        if observed_date > as_of:
            raise InputError("observation date is after as-of date")
        if observed_date in seen:
            raise InputError("duplicate observation date")
        count = row["count"]
        if type(count) is not int or not 0 <= count <= MAX_COUNT:
            raise InputError("count must be an integer from 0 through 1000000")
        seen.add(observed_date)
        observations.append((observed_date, count))
    return data["kind"], sorted(observations)


def build_report(kind: str, observations: list[tuple[date, int]], as_of: date) -> dict:
    latest_date, latest_count = observations[-1]
    age = (as_of - latest_date).days
    intervals = []
    for (start, before), (end, after) in zip(observations, observations[1:]):
        days = (end - start).days
        intervals.append({
            "from": start.isoformat(), "to": end.isoformat(), "days": days,
            "net_change": after - before,
            "cadence": "weekly" if days == 7 else "gap" if days % 7 == 0 else "irregular",
            "expected_weekly_points_between": (days - 1) // 7,
        })

    window = observations[-WINDOW:]
    start_date, start_count = window[0]
    elapsed = (latest_date - start_date).days
    net = latest_count - start_count
    projection = {
        "status": "insufficient_samples", "date": None,
        "method": "latest up to 5 observations: net change / elapsed calendar days",
        "window_start": start_date.isoformat(), "window_end": latest_date.isoformat(),
        "sample_count": len(window), "elapsed_days": elapsed, "net_change": net,
        "installations_per_week": round(net * 7 / elapsed, 6) if elapsed else None,
        "assumption": "The observed net daily rate continues unchanged; no uncertainty estimate.",
    }
    if latest_count >= TARGET:
        projection["status"] = "already_observed_at_target"
    elif age > 7:
        projection["status"] = "stale_observation"
    elif len(window) >= 3 and elapsed >= 14:
        if net <= 0:
            projection["status"] = "nonpositive_growth"
        elif latest_count <= observations[-2][1]:
            projection["status"] = "latest_interval_not_growing"
        else:
            # Integer ceiling avoids rounding a fractional day down or using float rates.
            days_to_target = ((TARGET - latest_count) * elapsed + net - 1) // net
            if days_to_target > (MAX_DATE - latest_date).days:
                projection["status"] = "beyond_supported_date"
            else:
                projection["status"] = "conditional_projection"
                projection["date"] = (latest_date + timedelta(days=days_to_target)).isoformat()

    reached = [day.isoformat() for day, count in observations if count >= TARGET]
    return {
        "kind": kind,
        "evidence_notice": (
            "SYNTHETIC EXAMPLE ONLY: no real installation evidence."
            if kind == "synthetic" else
            "Owner-supplied aggregates; source and metric are not verified by this tool."
        ),
        "as_of": as_of.isoformat(), "target": TARGET,
        "target_basis": "Issue #859 planning target; not a Marketplace eligibility determination.",
        "latest": {"date": latest_date.isoformat(), "count": latest_count, "age_days": age},
        "freshness": "stale" if age > 7 else "within_7_days",
        "first_observed_at_target": reached[0] if reached else None,
        "intervals": intervals,
        "projection": projection,
    }


def main(argv: list[str] | None = None) -> int:
    parser = SanitizedArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="aggregate-only JSON file (see runbook)")
    parser.add_argument("--as-of", required=True, help="report date YYYY-MM-DD; no implicit clock")
    parser.add_argument("--output", type=Path, help="create a new report file; default is stdout")
    args = parser.parse_args(argv)
    try:
        as_of = parse_date(args.as_of)
        kind, observations = load_observations(args.input, as_of)
        rendered = json.dumps(build_report(kind, observations, as_of), indent=2, allow_nan=False) + "\n"
    except (InputError, OSError):
        # Never echo input values, paths or parse excerpts into logs.
        print("error: invalid or unreadable aggregate input; check the runbook schema and limits", file=sys.stderr)
        return 2
    try:
        if args.output:
            # Exclusive creation prevents replacing an input, prior evidence, or symlink target.
            with args.output.open("x", encoding="utf-8") as handle:
                handle.write(rendered)
        else:
            sys.stdout.write(rendered)
    except OSError:
        print("error: report output could not be created or written", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
