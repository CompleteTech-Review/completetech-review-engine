"""Offline regression tests for scripts/verify-image-attestation.sh.

A fake `gh` on PATH writes its argv (NUL-separated) to a log and exits with
FAKE_GH_EXIT. The tests assert the exact argument vector the verifier passes, that every
malformed input fails before gh runs, and that the flags it uses exist in the installed
`gh attestation verify` (when gh is present). Nothing here reaches GitHub.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "scripts/verify-image-attestation.sh"
SIGNER_FILE = REPO_ROOT / ".github/workflows/images.yml"
REPO = "CompleteTech-Review/completetech-review-engine"
SHA = "0123456789abcdef0123456789abcdef01234567"
DIGEST = "sha256:" + "ab" * 32
OIDC_ISSUER = "https://token.actions.githubusercontent.com"
PREDICATE = "https://slsa.dev/provenance/v1"
# Every flag the verifier passes to gh. The live-help test pins each one.
PINNED_FLAGS = [
    "--repo",
    "--signer-workflow",
    "--source-ref",
    "--source-digest",
    "--cert-oidc-issuer",
    "--predicate-type",
]

FAKE_GH = textwrap.dedent(
    """\
    #!/usr/bin/env bash
    # Fake gh: record argv NUL-separated, then exit with FAKE_GH_EXIT (default 0).
    set -euo pipefail
    printf '%s\\0' "$@" >"$FAKE_GH_LOG"
    if [ -n "${FAKE_GH_EXIT:-}" ] && [ "$FAKE_GH_EXIT" != 0 ]; then
      echo "fake gh: no attestations found" >&2
      exit "$FAKE_GH_EXIT"
    fi
    echo "Loaded attestation (fake)"
    """
)


class VerifyAttestationScriptTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self.bin_dir = root / "bin"
        self.bin_dir.mkdir()
        self.log = root / "gh-argv.bin"
        fake = self.bin_dir / "gh"
        fake.write_text(FAKE_GH, encoding="utf-8")
        fake.chmod(0o755)
        self.bash = shutil.which("bash")
        self.assertIsNotNone(self.bash, "bash is required to run the verifier")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def run_verifier(self, *args: str, gh_exit: int = 0, path: str | None = None):
        env = dict(os.environ)
        env["PATH"] = path if path is not None else f"{self.bin_dir}{os.pathsep}{os.environ.get('PATH', '')}"
        env["FAKE_GH_LOG"] = str(self.log)
        env["FAKE_GH_EXIT"] = str(gh_exit)
        env.pop("GH_TOKEN", None)
        return subprocess.run(
            [self.bash, str(SCRIPT), *args],
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )

    def gh_argv(self) -> list[str] | None:
        if not self.log.exists():
            return None
        return self.log.read_bytes().decode("utf-8").split("\0")[:-1]

    def valid_args(self, image: str = "ctr-api", ref: str = "refs/heads/main") -> list[str]:
        return [image, DIGEST, REPO, ref, SHA]

    def assert_rejected(self, args: list[str], reason_fragment: str) -> None:
        result = self.run_verifier(*args)
        self.assertEqual(result.returncode, 1, f"expected rejection for {args!r}: {result.stderr}")
        self.assertIn("FAIL:", result.stderr)
        self.assertIn(reason_fragment, result.stderr)
        self.assertIsNone(self.gh_argv(), f"gh must not run for rejected input {args!r}")

    # --- wiring: the exact argument vector -------------------------------------------

    def test_valid_run_passes_exact_identity_to_gh(self) -> None:
        result = self.run_verifier(*self.valid_args())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            self.gh_argv(),
            [
                "attestation",
                "verify",
                f"oci://ghcr.io/completetech-review/ctr-api@{DIGEST}",
                "--repo",
                REPO,
                "--signer-workflow",
                f"{REPO}/.github/workflows/images.yml",
                "--source-ref",
                "refs/heads/main",
                "--source-digest",
                SHA,
                "--cert-oidc-issuer",
                OIDC_ISSUER,
                "--predicate-type",
                PREDICATE,
            ],
        )
        self.assertIn("verified ghcr.io/completetech-review/ctr-api@", result.stdout)

    def test_signer_path_is_the_publish_workflow_file(self) -> None:
        self.assertTrue(SIGNER_FILE.is_file(), "the pinned signer workflow must exist")
        self.run_verifier(*self.valid_args())
        argv = self.gh_argv()
        self.assertIsNotNone(argv)
        self.assertEqual(argv[argv.index("--signer-workflow") + 1], f"{REPO}/.github/workflows/images.yml")

    def test_every_image_and_a_tag_ref_are_accepted(self) -> None:
        for image in ("ctr-api", "ctr-worker", "ctr-web"):
            with self.subTest(image=image):
                result = self.run_verifier(*self.valid_args(image=image))
                self.assertEqual(result.returncode, 0, result.stderr)
                argv = self.gh_argv()
                self.assertIn(f"oci://ghcr.io/completetech-review/{image}@{DIGEST}", argv)
        result = self.run_verifier(*self.valid_args(ref="refs/tags/v1.2.3"))
        self.assertEqual(result.returncode, 0, result.stderr)
        argv = self.gh_argv()
        self.assertEqual(argv[argv.index("--source-ref") + 1], "refs/tags/v1.2.3")

    def test_gh_failure_fails_the_job_with_gh_exit_code(self) -> None:
        result = self.run_verifier(*self.valid_args(), gh_exit=4)
        self.assertEqual(result.returncode, 4, result.stderr)
        self.assertNotIn("verified ghcr.io", result.stdout)
        self.assertIn("no attestations found", result.stderr)

    # --- argument count ---------------------------------------------------------------

    def test_missing_or_extra_arguments_fail_with_usage(self) -> None:
        full = self.valid_args()
        for count in (0, 1, 2, 3, 4, 6):
            with self.subTest(count=count):
                args = full[:count] if count <= 5 else full + ["extra"]
                result = self.run_verifier(*args)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn("usage:", result.stderr)
                self.assertIn(f"expected 5 arguments, got {len(args)}", result.stderr)
                self.assertIsNone(self.gh_argv())

    # --- strict validation of every input --------------------------------------------

    def test_image_must_be_a_known_publish_image(self) -> None:
        for bad in ("ctr-admin", "ctr-api2", "ctr-api/../x", "CTR-API", "", "ctr-api:main", "-ctr-api"):
            with self.subTest(image=bad):
                self.assert_rejected([bad, DIGEST, REPO, "refs/heads/main", SHA], "image must be")

    def test_digest_must_be_a_full_lowercase_sha256(self) -> None:
        bad_digests = [
            "main",
            "ctr-api:main",
            "sha256:" + "AB" * 32,
            "sha256:" + "ab" * 31,
            "sha256:" + "ab" * 33,
            "sha512:" + "ab" * 32,
            DIGEST + "\n",
            f"{DIGEST}@sha256:{'cd' * 32}",
            "sha256:$(id)",
        ]
        for bad in bad_digests:
            with self.subTest(digest=bad):
                self.assert_rejected(["ctr-api", bad, REPO, "refs/heads/main", SHA], "digest must be")

    def test_repository_must_be_owner_and_repo(self) -> None:
        bad_repos = [
            "owner",
            "owner/repo/extra",
            "-evil/repo",
            "--repo=other/repo",
            "owner/re po",
            "owner/repo;id",
            "../owner/repo",
            "owner/$(id)",
            "",
        ]
        for bad in bad_repos:
            with self.subTest(repository=bad):
                self.assert_rejected(["ctr-api", DIGEST, bad, "refs/heads/main", SHA], "repository must be")

    def test_source_ref_must_be_a_branch_or_tag_ref(self) -> None:
        bad_refs = [
            "main",
            "refs/pull/1/merge",
            "refs/remotes/origin/main",
            "refs/heads/a..b",
            "refs/heads/x y",
            "refs/heads/$(id)",
            "refs/heads/main\n",
            "refs/heads/",
            "--source-ref=refs/heads/main",
        ]
        for bad in bad_refs:
            with self.subTest(ref=bad):
                self.assert_rejected(["ctr-api", DIGEST, REPO, bad, SHA], "source ref must be")

    def test_source_sha_must_be_a_full_lowercase_commit(self) -> None:
        bad_shas = ["0123abc", SHA.upper(), SHA + "0", SHA[:-1], "g" * 40, "$(id)" + SHA[5:]]
        for bad in bad_shas:
            with self.subTest(sha=bad):
                self.assert_rejected(["ctr-api", DIGEST, REPO, "refs/heads/main", bad], "source sha must be")

    # --- environment ------------------------------------------------------------------

    def test_missing_gh_fails_before_any_verification(self) -> None:
        empty = Path(self._tmp.name) / "empty-path"
        empty.mkdir()
        result = self.run_verifier(*self.valid_args(), path=str(empty))
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("gh CLI not found on PATH", result.stderr)


class PinnedGhFlagsTests(unittest.TestCase):
    """The verifier's flags must exist in the gh that CI runs, not only in our fake."""

    def test_script_passes_exactly_the_pinned_flags(self) -> None:
        text = SCRIPT.read_text(encoding="utf-8")
        gh_block = text[text.index("gh attestation verify") :]
        gh_block = gh_block[: gh_block.index("\n\n")]
        used = sorted(set(re.findall(r"--[a-z][a-z-]*", gh_block)))
        self.assertEqual(used, sorted(PINNED_FLAGS))

    def test_installed_gh_attestation_verify_supports_every_pinned_flag(self) -> None:
        gh = shutil.which("gh")
        if gh is None:
            if os.environ.get("CI"):
                self.fail("gh is required in CI to pin the attestation verify flags")
            self.skipTest("gh is not installed; flag support is checked in CI")
        result = subprocess.run(
            [gh, "attestation", "verify", "--help"],
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        for flag in PINNED_FLAGS:
            with self.subTest(flag=flag):
                self.assertRegex(result.stdout, re.escape(flag) + r"\b")


if __name__ == "__main__":
    sys.exit(unittest.main(verbosity=2))
