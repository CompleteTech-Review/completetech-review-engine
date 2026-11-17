#!/usr/bin/env python3
"""Prove the actual mock-plan transport assertion rejects narrowed/disabled denial."""

import pathlib
import shutil
import subprocess
import sys
import tempfile

validation = pathlib.Path(sys.argv[1])
original = (validation.parent / "modules/environment-substrate/main.tf").read_text()
marker = 'resource "aws_s3_bucket_policy" "evidence"'
start = original.index(marker)
# Isolate the transport policy so the S3 endpoint policy is never mutated instead.
prefix, policy = original[:start], original[start:]
mutants = (
    ('Effect = "Deny"', 'Effect = "Allow"', "allow effect"),
    ('Principal = "*"', 'Principal = "123456789012"', "limited principal"),
    ('Action = "s3:*"', 'Action = "s3:DeleteBucket"', "limited actions"),
    ('[aws_s3_bucket.evidence.arn, "${aws_s3_bucket.evidence.arn}/*"]', '[aws_s3_bucket.evidence.arn]', "bucket only"),
    ('[aws_s3_bucket.evidence.arn, "${aws_s3_bucket.evidence.arn}/*"]', '["${aws_s3_bucket.evidence.arn}/*"]', "objects only"),
    ('"aws:SecureTransport" = "false"', '"aws:SecureTransport" = "true"', "inverted transport"),
)
with tempfile.TemporaryDirectory() as directory:
    mirror = pathlib.Path(directory)
    # check.sh initialized a cache-backed provider tree; reuse its symlinks/lock.
    shutil.copytree(validation, mirror / "validation", symlinks=True)
    shutil.copytree(validation.parent / "modules", mirror / "modules", symlinks=True)
    tests = mirror / "validation/tests/substrate.tftest.hcl"
    tests.write_text(tests.read_text().split('run "reject_production"', 1)[0])
    source = mirror / "modules/environment-substrate/main.tf"

    def run(contents, label, expected):
        source.write_text(contents)
        result = subprocess.run(
            ["terraform", f"-chdir={mirror / 'validation'}", "test", "-no-color"],
            capture_output=True, text=True, timeout=120,
        )
        output = result.stdout + result.stderr
        if expected:
            okay = result.returncode == 0 and "1 passed, 0 failed" in output
        else:
            okay = (result.returncode != 0 and "Error: Test assertion failed" in output
                    and "Insecure transport denial must cover" in output
                    and "0 passed, 1 failed" in output)
        if not okay:
            raise SystemExit(f"transport {label}: unexpected result {result.returncode}\n{output}")
        print(f"transport {label}: passed", flush=True)

    run(original, "original", True)
    for before, after, label in mutants:
        if policy.count(before) != 1:
            raise SystemExit(f"transport {label}: source mutation target is ambiguous")
        run(prefix + policy.replace(before, after, 1), label, False)
