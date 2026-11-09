"""Offline regression tests for scripts/verify-image-attestation.sh.

A fake `gh` on PATH answers `--version` from FAKE_GH_VERSION and, for every other call,
writes its argv (NUL-separated) to a log and exits with FAKE_GH_EXIT. Git is real, so
ref names are checked against Git's own grammar. The tests assert the exact argument
vector the verifier passes, that every malformed input fails before gh runs, and that the
flags it uses exist in the installed `gh attestation verify` (when gh is present).
Nothing here reaches GitHub.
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
MIN_GH = "2.102.0"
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
    # Fake gh. --version prints FAKE_GH_VERSION (exit 1 when FAKE_GH_VERSION_EXIT is set).
    # Any other call records argv NUL-separated, then exits with FAKE_GH_EXIT (default 0).
    set -euo pipefail
    if [ "${1:-}" = "--version" ]; then
      if [ -n "${FAKE_GH_VERSION_EXIT:-}" ]; then
        exit 1
      fi
      printf 'gh version %s (2026-10-26)\\nhttps://github.com/cli/cli/releases/tag/v%s\\n' \\
        "$FAKE_GH_VERSION" "$FAKE_GH_VERSION"
      exit 0
    fi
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
        self.git = shutil.which("git")
        self.assertIsNotNone(self.bash, "bash is required to run the verifier")
        self.assertIsNotNone(self.git, "git is required to check source refs")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def run_verifier(
        self,
        *args: str,
        gh_exit: int = 0,
        gh_version: str = "2.103.3",
        gh_version_exit: bool = False,
        path: str | None = None,
    ):
        env = dict(os.environ)
        env["PATH"] = path if path is not None else f"{self.bin_dir}{os.pathsep}{os.environ.get('PATH', '')}"
        env["FAKE_GH_LOG"] = str(self.log)
        env["FAKE_GH_EXIT"] = str(gh_exit)
        env["FAKE_GH_VERSION"] = gh_version
        if gh_version_exit:
            env["FAKE_GH_VERSION_EXIT"] = "1"
        else:
            env.pop("FAKE_GH_VERSION_EXIT", None)
        env.pop("GH_TOKEN", None)
        return subprocess.run(
            [self.bash, str(SCRIPT), *args],
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )

    def git_only_path(self) -> str:
        """A PATH with git but no gh, for the missing-gh case."""
        git_dir = Path(self._tmp.name) / "git-only"
        git_dir.mkdir(exist_ok=True)
        link = git_dir / "git"
        if not link.exists():
            link.symlink_to(self.git)
        return str(git_dir)

    def gh_argv(self) -> list[str] | None:
        if not self.log.exists():
            return None
        return self.log.read_bytes().decode("utf-8").split("\0")[:-1]

    def valid_args(self, image: str = "ctr-api", ref: str = "refs/heads/main") -> list[str]:
        return [image, DIGEST, REPO, ref, SHA]

    def assert_rejected(self, args: list[str], reason_fragment: str, **kwargs) -> None:
        result = self.run_verifier(*args, **kwargs)
        self.assertEqual(result.returncode, 1, f"expected rejection for {args!r}: {result.stderr}")
        self.assertIn("FAIL:", result.stderr)
        self.assertIn(reason_fragment, result.stderr)
        self.assertIsNone(self.gh_argv(), f"gh must not verify rejected input {args!r}")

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

    def test_every_image_is_accepted(self) -> None:
        for image in ("ctr-api", "ctr-worker", "ctr-web"):
            with self.subTest(image=image):
                result = self.run_verifier(*self.valid_args(image=image))
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(f"oci://ghcr.io/completetech-review/{image}@{DIGEST}", self.gh_argv())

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

    def test_source_sha_must_be_a_full_lowercase_commit(self) -> None:
        bad_shas = ["0123abc", SHA.upper(), SHA + "0", SHA[:-1], "g" * 40, "$(id)" + SHA[5:]]
        for bad in bad_shas:
            with self.subTest(sha=bad):
                self.assert_rejected(["ctr-api", DIGEST, REPO, "refs/heads/main", bad], "source sha must be")

    # --- source ref: prefix, control characters, Git grammar -------------------------

    def test_source_ref_outside_branches_and_tags_is_rejected(self) -> None:
        bad_refs = [
            "main",
            "refs/pull/1/merge",
            "refs/remotes/origin/main",
            "refs/heads/",
            "refs/tags/",
            "--source-ref=refs/heads/main",
            "",
        ]
        for bad in bad_refs:
            with self.subTest(ref=bad):
                self.assert_rejected(["ctr-api", DIGEST, REPO, bad, SHA], "source ref must be")

    def test_source_ref_with_control_characters_is_rejected(self) -> None:
        for bad in ("refs/heads/main\n", "refs/heads/a\tb", "refs/heads/a\nb", "refs/heads/a\rb"):
            with self.subTest(ref=bad):
                self.assert_rejected(["ctr-api", DIGEST, REPO, bad, SHA], "source ref must be")

    def test_source_ref_rejected_by_git_grammar_is_rejected(self) -> None:
        bad_refs = [
            "refs/heads/a..b",
            "refs/heads/a.lock",
            "refs/heads/a.lock/b",
            "refs/heads/a@{b",
            "refs/heads/a~1",
            "refs/heads/a^1",
            "refs/heads/a:b",
            "refs/heads/a*b",
            "refs/heads/a?b",
            "refs/heads/a[b",
            "refs/heads/a\\b",
            "refs/heads/x y",
            "refs/heads//x",
            "refs/heads/x/",
            "refs/heads/.hidden",
            "refs/heads/a.",
        ]
        for bad in bad_refs:
            with self.subTest(ref=bad):
                self.assert_rejected(["ctr-api", DIGEST, REPO, bad, SHA], "not a valid Git ref name")

    def test_valid_git_ref_names_are_passed_through_unchanged(self) -> None:
        good_refs = [
            "refs/heads/main",
            "refs/heads/release+test",
            "refs/tags/v1.0+build",
            "refs/tags/pkg@1.2.3",
            "refs/heads/a%20b",
            "refs/heads/a#b",
            "refs/heads/ünïcode-branch",
            "refs/heads/feature/中文",
            "refs/heads/-leading-dash",
            "refs/heads/a/b/c",
        ]
        for good in good_refs:
            with self.subTest(ref=good):
                result = self.run_verifier(*self.valid_args(ref=good))
                self.assertEqual(result.returncode, 0, result.stderr)
                argv = self.gh_argv()
                self.assertEqual(argv[argv.index("--source-ref") + 1], good)

    def test_shell_metacharacters_in_a_valid_ref_stay_data(self) -> None:
        # Git accepts these names, so they reach gh. They are one quoted argv element and
        # are never evaluated, so the value that gh receives is the literal text.
        for good in ("refs/heads/$(id)", "refs/heads/a;id", "refs/heads/a&b", "refs/heads/a`b", "refs/heads/a$b"):
            with self.subTest(ref=good):
                result = self.run_verifier(*self.valid_args(ref=good))
                self.assertEqual(result.returncode, 0, result.stderr)
                argv = self.gh_argv()
                self.assertEqual(argv[argv.index("--source-ref") + 1], good)
                self.assertNotIn("uid=", result.stdout + result.stderr)
                self.assertEqual(len(argv), 15, argv)

    def test_missing_git_fails_closed_before_gh(self) -> None:
        empty = Path(self._tmp.name) / "no-git"
        empty.mkdir()
        result = self.run_verifier(*self.valid_args(), path=str(self.bin_dir) + os.pathsep + str(empty))
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("git not found on PATH", result.stderr)
        self.assertIsNone(self.gh_argv())

    # --- gh version guard --------------------------------------------------------------

    def test_gh_older_than_minimum_is_rejected_before_verification(self) -> None:
        for old in ("2.101.0", "2.9.9", "1.99.0", "2.10.0"):
            with self.subTest(version=old):
                self.assert_rejected(self.valid_args(), f"older than {MIN_GH}", gh_version=old)

    def test_gh_at_or_above_minimum_is_accepted(self) -> None:
        for new in ("2.102.0", "2.103.3", "2.102.1", "3.0.0"):
            with self.subTest(version=new):
                result = self.run_verifier(*self.valid_args(), gh_version=new)
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_unreadable_gh_version_fails_closed(self) -> None:
        for bad in ("two.point", "", "2.102"):
            with self.subTest(version=bad):
                self.assert_rejected(self.valid_args(), "could not read the gh version", gh_version=bad)
        self.assert_rejected(self.valid_args(), "gh --version failed", gh_version_exit=True)

    # --- environment ------------------------------------------------------------------

    def test_missing_gh_fails_before_any_verification(self) -> None:
        result = self.run_verifier(*self.valid_args(), path=self.git_only_path())
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("gh CLI not found on PATH", result.stderr)
        self.assertIsNone(self.gh_argv())


class PinnedGhFlagsTests(unittest.TestCase):
    """The verifier's flags must exist in the gh that CI runs, not only in our fake."""

    def test_script_passes_exactly_the_pinned_flags(self) -> None:
        text = SCRIPT.read_text(encoding="utf-8")
        gh_block = text[text.index("gh attestation verify") :]
        gh_block = gh_block[: gh_block.index("\n\n")]
        used = sorted(set(re.findall(r"--[a-z][a-z-]*", gh_block)))
        self.assertEqual(used, sorted(PINNED_FLAGS))

    def test_minimum_version_is_declared_in_the_script(self) -> None:
        self.assertIn(f'MIN_GH_VERSION="{MIN_GH}"', SCRIPT.read_text(encoding="utf-8"))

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

    def test_installed_gh_is_at_least_the_minimum_version(self) -> None:
        gh = shutil.which("gh")
        if gh is None:
            if os.environ.get("CI"):
                self.fail("gh is required in CI to check the minimum version")
            self.skipTest("gh is not installed; the version is checked in CI")
        result = subprocess.run([gh, "--version"], capture_output=True, text=True, timeout=60, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        match = re.match(r"gh version (\d+)\.(\d+)\.(\d+)", result.stdout)
        self.assertIsNotNone(match, result.stdout)
        installed = tuple(int(part) for part in match.groups())
        self.assertGreaterEqual(installed, tuple(int(part) for part in MIN_GH.split(".")))


if __name__ == "__main__":
    sys.exit(unittest.main(verbosity=2))
