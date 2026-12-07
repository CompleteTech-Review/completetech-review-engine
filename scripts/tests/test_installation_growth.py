"""Synthetic behavior tests for the offline installation growth command."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/report_installation_growth.py"
FIXTURE = ROOT / "fixtures/installation-growth/synthetic-weekly.json"


def aggregate(counts=(40, 50, 60), dates=("2026-10-12", "2026-10-19", "2026-10-26")):
    return {"kind": "synthetic", "observations": [
        {"date": day, "count": count} for day, count in zip(dates, counts)
    ]}


class InstallationGrowthTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.directory = Path(self.temporary.name)
        self.input = self.directory / "input.json"
        self.output = self.directory / "report.json"

    def invoke(self, data=None, *, raw=None, as_of="2026-10-26", output=False):
        self.input.write_bytes(raw if raw is not None else json.dumps(data).encode("utf-8"))
        args = [sys.executable, str(SCRIPT), str(self.input), "--as-of", as_of]
        if output:
            args += ["--output", str(self.output)]
        return subprocess.run(args, capture_output=True, text=True, timeout=5, check=False)

    def report(self, data, **kwargs):
        result = self.invoke(data, **kwargs)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, "")
        return json.loads(result.stdout)

    def test_weekly_net_growth_and_conditional_projection(self):
        report = self.report(aggregate())
        self.assertEqual(report["latest"], {"date": "2026-10-26", "count": 60, "age_days": 0})
        self.assertEqual(report["target"], 100)
        self.assertEqual([row["net_change"] for row in report["intervals"]], [10, 10])
        self.assertEqual([row["cadence"] for row in report["intervals"]], ["weekly", "weekly"])
        self.assertEqual(report["projection"]["date"], "2026-11-23")
        self.assertEqual(report["projection"]["installations_per_week"], 10)
        self.assertEqual(report["projection"]["status"], "conditional_projection")
        self.assertIn("SYNTHETIC EXAMPLE ONLY", report["evidence_notice"])
        self.assertFalse(self.output.exists())
        self.assertEqual(sorted(path.name for path in self.directory.iterdir()), ["input.json"])

    def test_fixture_runs_deterministically_and_only_explicit_output_writes(self):
        raw = FIXTURE.read_bytes()
        first = self.invoke(raw=raw, as_of="2026-11-02")
        second = self.invoke(raw=raw, as_of="2026-11-02", output=True)
        self.assertEqual((first.returncode, second.returncode), (0, 0))
        self.assertEqual(second.stdout, "")
        self.assertEqual(first.stdout, self.output.read_text(encoding="utf-8"))
        self.assertEqual(json.loads(first.stdout)["projection"]["date"], "2026-11-23")

    def test_existing_output_and_input_are_never_overwritten(self):
        self.output.write_text("preserve", encoding="utf-8")
        result = self.invoke(aggregate(), output=True)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(self.output.read_text(), "preserve")
        original = self.input.read_bytes()
        result = subprocess.run(
            [sys.executable, str(SCRIPT), str(self.input), "--as-of", "2026-10-26",
             "--output", str(self.input)], capture_output=True, text=True, timeout=5,
        )
        self.assertEqual(result.returncode, 2)
        self.assertEqual(self.input.read_bytes(), original)

    def test_insufficient_samples_and_short_span(self):
        cases = [aggregate((5,), ("2026-10-26",)),
                 aggregate((5, 10), ("2026-10-19", "2026-10-26")),
                 aggregate((5, 10, 15), ("2026-10-24", "2026-10-25", "2026-10-26"))]
        for data in cases:
            with self.subTest(data=data):
                projection = self.report(data)["projection"]
                self.assertEqual(projection["status"], "insufficient_samples")
                self.assertIsNone(projection["date"])

    def test_zero_declining_and_latest_flat_or_declining_suppress_projection(self):
        for counts, expected in [((10, 10, 10), "nonpositive_growth"),
                                 ((30, 20, 10), "nonpositive_growth"),
                                 ((10, 30, 20), "latest_interval_not_growing"),
                                 ((10, 20, 20), "latest_interval_not_growing")]:
            with self.subTest(counts=counts):
                projection = self.report(aggregate(counts))["projection"]
                self.assertEqual(projection["status"], expected)
                self.assertIsNone(projection["date"])

    def test_stale_data_retains_known_count_without_projecting(self):
        report = self.report(aggregate(), as_of="2026-11-03")
        self.assertEqual(report["freshness"], "stale")
        self.assertEqual(report["latest"]["age_days"], 8)
        self.assertEqual(report["projection"]["status"], "stale_observation")
        self.assertIsNone(report["projection"]["date"])
        fresh = self.report(aggregate(), as_of="2026-11-02")
        self.assertEqual(fresh["projection"]["status"], "conditional_projection")

    def test_reached_target_reports_first_observed_date_not_crossing_estimate(self):
        report = self.report(aggregate((90, 100, 110)))
        self.assertEqual(report["projection"]["status"], "already_observed_at_target")
        self.assertIsNone(report["projection"]["date"])
        self.assertEqual(report["first_observed_at_target"], "2026-10-19")
        fallen = self.report(aggregate((110, 105, 90)))
        self.assertEqual(fallen["projection"]["status"], "nonpositive_growth")

    def test_missing_and_irregular_intervals_use_elapsed_days(self):
        report = self.report(aggregate((20, 30, 40),
                             ("2026-09-28", "2026-10-12", "2026-10-26")))
        self.assertEqual([row["cadence"] for row in report["intervals"]], ["gap", "gap"])
        self.assertEqual([row["expected_weekly_points_between"] for row in report["intervals"]], [1, 1])
        self.assertEqual(report["projection"]["date"], "2027-01-18")
        irregular = self.report(aggregate((20, 30, 40),
                                ("2026-10-01", "2026-10-11", "2026-10-26")))
        self.assertEqual([row["days"] for row in irregular["intervals"]], [10, 15])
        self.assertEqual([row["cadence"] for row in irregular["intervals"]], ["irregular", "irregular"])
        self.assertEqual(irregular["projection"]["date"], "2027-01-09")

    def test_latest_five_window_excludes_old_rate_and_accepts_unsorted_input(self):
        data = aggregate((0, 40, 50, 60, 70, 80),
                         ("2026-09-21", "2026-09-28", "2026-10-05",
                          "2026-10-12", "2026-10-19", "2026-10-26"))
        report = self.report(data)
        data["observations"].reverse()
        self.assertEqual(self.report(data), report)
        self.assertEqual(report["projection"]["sample_count"], 5)
        self.assertEqual(report["projection"]["window_start"], "2026-09-28")
        self.assertEqual(report["projection"]["date"], "2026-11-09")

    def test_fractional_day_is_rounded_up_and_unrepresentable_date_is_explicit(self):
        report = self.report(aggregate((90, 93, 96)))
        self.assertEqual(report["projection"]["date"], "2026-11-05")
        far = self.report(aggregate((0, 0, 1), ("2099-12-01", "2099-12-08", "2099-12-15")),
                          as_of="2099-12-15")
        self.assertEqual(far["projection"]["status"], "beyond_supported_date")
        self.assertIsNone(far["projection"]["date"])

    def test_observed_input_is_marked_unverified(self):
        data = aggregate()
        data["kind"] = "observed"
        report = self.report(data)
        self.assertEqual(report["kind"], "observed")
        self.assertIn("not verified", report["evidence_notice"])

    def test_invalid_schema_types_counts_and_dates_emit_no_artifact(self):
        invalid = [None, [], {}, {"kind": "synthetic", "observations": []}]
        for field, value in [("kind", "real"), ("kind", []), ("observations", {}),
                             ("customer", "DO-NOT-ECHO")]:
            data = aggregate()
            data[field] = value
            invalid.append(data)
        for count in [True, False, -1, 1.5, "10", None, 1_000_001, float("inf")]:
            data = aggregate()
            data["observations"][0]["count"] = count
            invalid.append(data)
        for day in ["2026-02-30", "2026-2-01", "2026-10-27", "1999-12-31",
                    "2100-01-01", "2026-10-12T00:00:00Z", True, None]:
            data = aggregate()
            data["observations"][0]["date"] = day
            invalid.append(data)
        for row in [None, [], {"date": "2026-10-12"},
                    {"date": "2026-10-12", "count": 1, "id": "DO-NOT-ECHO"}]:
            data = aggregate()
            data["observations"][0] = row
            invalid.append(data)
        duplicate = aggregate()
        duplicate["observations"].append(duplicate["observations"][0])
        invalid.append(duplicate)
        for data in invalid:
            with self.subTest(data=data):
                result = self.invoke(data, output=True)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, "")
                self.assertNotIn("DO-NOT-ECHO", result.stderr)
                self.assertFalse(self.output.exists())

    def test_duplicate_keys_bad_json_encoding_and_resource_limits(self):
        bad = [b'{"kind":"synthetic","kind":"observed","observations":[]}',
               b'{"kind":"synthetic","observations":[{"date":"2026-10-26","count":1,"count":2}]}',
               b'{"kind":NaN}', b'{"kind":Infinity}', b'{', b'\xff',
               '{"kind":"synthetic"}'.encode("utf-16"), b' ' * 1_048_577,
               b'[' * 2000 + b']' * 2000]
        oversized = aggregate()
        oversized["observations"] *= 1734  # 5202 rows, independently above the row limit.
        bad.append(json.dumps(oversized).encode())
        for raw in bad:
            with self.subTest(size=len(raw)):
                result = self.invoke(raw=raw, output=True)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, "")
                self.assertNotIn("Traceback", result.stderr)
                self.assertFalse(self.output.exists())

    def test_invalid_as_of_and_unreadable_input_fail_cleanly(self):
        for value in ["tomorrow", "2026-02-29", "2100-01-01"]:
            result = self.invoke(aggregate(), as_of=value, output=True)
            self.assertEqual(result.returncode, 2)
            self.assertFalse(self.output.exists())
        missing = subprocess.run(
            [sys.executable, str(SCRIPT), str(self.directory / "missing"), "--as-of", "2026-10-26"],
            capture_output=True, text=True, timeout=5,
        )
        self.assertEqual(missing.returncode, 2)
        self.assertEqual(missing.stdout, "")
        self.assertNotIn("Traceback", missing.stderr)

    def test_invalid_command_lines_omit_supplied_values_and_emit_no_artifact(self):
        sentinel = "SYNTHETIC-DO-NOT-ECHO"
        source = self.directory / f"{sentinel}-input.json"
        output = self.directory / f"{sentinel}-report.json"
        source.write_text(json.dumps(aggregate()), encoding="utf-8")
        valid = [str(source), "--as-of", "2026-10-26", "--output", str(output)]
        cases = {
            "extra positional path": valid + [str(self.directory / f"{sentinel}-extra")],
            "unknown option with attached value": valid + [f"--unexpected={sentinel}"],
            "unknown option with separate value": valid + ["--unexpected", sentinel],
            "unknown option name": valid + [f"--{sentinel}"],
            "missing required as-of": [str(source), "--output", str(output)],
            "missing as-of value": [str(source), "--output", str(output), "--as-of"],
            "missing output value": [str(source), "--as-of", "2026-10-26", "--output"],
            "missing required input": ["--as-of", "2026-10-26", "--output", str(output)],
            "no arguments": [],
        }
        for case, args in cases.items():
            with self.subTest(case=case):
                result = subprocess.run(
                    [sys.executable, str(SCRIPT), *args],
                    capture_output=True, text=True, timeout=5, check=False,
                )
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, "")
                self.assertNotIn(sentinel, result.stderr)
                self.assertNotIn(str(self.directory), result.stderr)
                self.assertNotIn("Traceback", result.stderr)
                self.assertIn("error:", result.stderr)
                self.assertFalse(output.exists())
                self.assertFalse(self.output.exists())

    def test_help_succeeds_without_required_arguments_or_output(self):
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "--help"],
            capture_output=True, text=True, timeout=5, check=False,
        )
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stderr, "")
        self.assertIn("usage:", result.stdout)
        self.assertIn("--as-of", result.stdout)
        self.assertIn("--output", result.stdout)
        self.assertEqual(list(self.directory.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
