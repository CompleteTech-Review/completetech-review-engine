"""Offline regression tests for the image publish path's configuration and runbooks.

These read repository files only. They pin the publish job's permissions, concurrency,
step order and expression placement; the Dependabot Docker entry for the pinned Node
base image; and the runbook facts about attestation verification.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
IMAGES = REPO_ROOT / ".github/workflows/images.yml"
IMAGE_POLICY = REPO_ROOT / ".github/workflows/image-policy.yml"
DEPENDABOT = REPO_ROOT / ".github/dependabot.yml"
VERIFY_SCRIPT = REPO_ROOT / "scripts/verify-image-attestation.sh"
VERIFY_DOC = REPO_ROOT / "docs/operations/image-verification.md"
IMAGES_DOC = REPO_ROOT / "docs/operations/container-images.md"
BRANCH_DOC = REPO_ROOT / "docs/operations/branch-protection.md"
REPO = "CompleteTech-Review/completetech-review-engine"
IMAGE_NAMES = {"ctr-api", "ctr-worker", "ctr-web"}
DOCKERFILES = {
    "ctr-api": "apps/api/Dockerfile",
    "ctr-worker": "apps/worker/Dockerfile",
    "ctr-web": "apps/web/Dockerfile",
}
# The base image is a structural rule, not a frozen version. A Dependabot patch or minor
# bump within Node 24 with the same variant and a full digest must pass. Major, variant
# and digest changes must fail. Only the tag and the digest may change between bumps.
NODE_BASE_REFERENCE = re.compile(r"node:24\.[0-9]+\.[0-9]+-bookworm-slim@sha256:[0-9a-f]{64}")


def base_reference_ok(reference: str) -> bool:
    return NODE_BASE_REFERENCE.fullmatch(reference) is not None


def load_yaml(path: Path) -> dict:
    with path.open(encoding="utf-8") as handle:
        data = yaml.safe_load(handle)
    assert isinstance(data, dict), f"{path} is not a mapping"
    return data


def triggers(data: dict) -> dict:
    # PyYAML parses the bare `on:` key as boolean True (YAML 1.1).
    return data.get("on", data.get(True, {}))


def steps_named(job: dict) -> dict[str, dict]:
    return {step["name"]: step for step in job["steps"] if "name" in step}


class ImagesWorkflowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.data = load_yaml(IMAGES)
        cls.build = cls.data["jobs"]["build"]
        cls.publish = cls.data["jobs"]["publish"]
        cls.request = cls.data["jobs"]["publication_request"]

    def test_only_main_push_and_manual_dispatch_trigger_images(self) -> None:
        events = triggers(self.data)
        self.assertEqual(set(events), {"push", "workflow_dispatch"})
        self.assertEqual(
            events["push"],
            {
                "branches": ["main"],
                "paths": [
                    "apps/**",
                    "packages/**",
                    "package.json",
                    "pnpm-lock.yaml",
                    "pnpm-workspace.yaml",
                    "tsconfig.base.json",
                    ".dockerignore",
                    ".github/workflows/images.yml",
                ],
            },
        )
        dispatch = events["workflow_dispatch"]
        self.assertEqual(set(dispatch), {"inputs"})
        self.assertEqual(set(dispatch["inputs"]), {"publish"})

    def test_top_level_permissions_are_read_only(self) -> None:
        self.assertEqual(self.data["permissions"], {"contents": "read"})

    def test_build_records_expire_after_14_days_and_digests_keep_default_retention(self) -> None:
        for job, name in ((self.build, "Build"), (self.publish, "Build and push")):
            with self.subTest(step=name):
                step = steps_named(job)[name]
                env = {**self.data.get("env", {}), **job.get("env", {}), **step.get("env", {})}
                self.assertEqual(env.get("DOCKER_BUILD_RECORD_RETENTION_DAYS"), "14")
        self.assertNotIn("retention-days", steps_named(self.publish)["Upload digest"]["with"])

    def test_concurrency_group_is_unchanged_and_cancels_only_pull_requests(self) -> None:
        concurrency = self.data["concurrency"]
        self.assertEqual(concurrency["group"], "images-${{ github.workflow }}-${{ github.ref }}")
        self.assertEqual(concurrency["cancel-in-progress"], "${{ github.event_name == 'pull_request' }}")

    def test_build_job_runs_without_publishing_on_all_supported_events(self) -> None:
        self.assertNotIn("if", self.build)
        self.assertNotIn("permissions", self.build)
        self.assertIs(steps_named(self.build)["Build"]["with"]["push"], False)
        self.assertEqual(
            {item["image"]: item["file"] for item in self.build["strategy"]["matrix"]["include"]},
            DOCKERFILES,
        )
        self.assertIn("Smoke packaged API runtime", steps_named(self.build))

    def test_manual_publication_is_a_typed_opt_in_and_defaults_to_false(self) -> None:
        publish_input = triggers(self.data)["workflow_dispatch"]["inputs"]["publish"]
        self.assertEqual(publish_input["type"], "boolean")
        self.assertIs(publish_input["default"], False)
        self.assertIs(publish_input["required"], False)

    def test_publication_requires_successful_builds_and_explicit_protected_main_dispatch(self) -> None:
        self.assertEqual(self.publish["needs"], ["build", "publication_request"])
        self.assertEqual(
            self.publish["if"],
            "needs.publication_request.outputs.publish == 'true'",
        )
        self.assertEqual(self.request["permissions"], {})
        self.assertNotIn("if", self.request)
        self.assertNotIn("continue-on-error", self.request)
        self.assertEqual(self.request["outputs"], {"publish": "${{ steps.policy.outputs.publish }}"})
        self.assertEqual(len(self.request["steps"]), 1)
        policy = self.request["steps"][0]
        self.assertEqual(policy["id"], "policy")
        self.assertNotIn("if", policy)
        self.assertNotIn("continue-on-error", policy)
        self.assertEqual(policy["shell"], "bash")
        self.assertEqual(policy["env"], {
            "EVENT_NAME": "${{ github.event_name }}",
            "SOURCE_REF": "${{ github.ref }}",
            "REF_PROTECTED": "${{ github.ref_protected }}",
            "PUBLISH_REQUESTED": "${{ inputs.publish }}",
        })

    def test_publication_event_input_and_ref_matrix(self) -> None:
        # Execute the actual shell policy with synthetic contexts. No credentials,
        # checkout, registry, or hosted Actions expression engine are involved.
        script = self.request["steps"][0]["run"]
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "outputs"
            for event in ("pull_request", "push", "workflow_dispatch", "schedule", "WORKFLOW_DISPATCH"):
                for ref in ("refs/heads/main", "refs/heads/Main", "refs/heads/MAIN", "refs/heads/feature", "refs/tags/main", ""):
                    for protected in ("false", "true", "TRUE", ""):
                        for publish in ("", "false", "true", "TRUE", "1"):
                            context = {
                                "EVENT_NAME": event,
                                "SOURCE_REF": ref,
                                "REF_PROTECTED": protected,
                                "PUBLISH_REQUESTED": publish,
                            }
                            output.write_text("", encoding="utf-8")
                            result = subprocess.run(
                                ["bash", "--noprofile", "--norc", "-c", script],
                                env={"PATH": os.defpath, "GITHUB_OUTPUT": str(output), **context},
                                capture_output=True, text=True, timeout=5, check=False,
                            )
                            expected = (event, ref, protected, publish) == (
                                "workflow_dispatch", "refs/heads/main", "true", "true"
                            )
                            with self.subTest(**context):
                                self.assertEqual(result.returncode, 0, result.stderr)
                                self.assertEqual(result.stdout, "")
                                self.assertEqual(output.read_text(encoding="utf-8"),
                                                 f"publish={str(expected).lower()}\n")

    def test_publish_job_permissions_are_exact(self) -> None:
        self.assertEqual(
            self.publish["permissions"],
            {"contents": "read", "packages": "write", "id-token": "write", "attestations": "write"},
        )

    def test_publish_matrix_covers_exactly_the_three_images_and_their_dockerfiles(self) -> None:
        matrix = self.publish["strategy"]["matrix"]["include"]
        self.assertEqual({item["image"]: item["file"] for item in matrix}, DOCKERFILES)
        for path in DOCKERFILES.values():
            self.assertTrue((REPO_ROOT / path).is_file(), path)

    def test_verify_step_runs_after_attest_and_before_record(self) -> None:
        names = [step.get("name") for step in self.publish["steps"]]
        attest = names.index("Attest build provenance")
        verify = names.index("Verify attestation")
        record = names.index("Record digest")
        self.assertLess(attest, verify)
        self.assertLess(verify, record)
        self.assertLess(names.index("Build and push"), attest)

    def test_verify_step_binds_the_exact_publish_identity(self) -> None:
        step = steps_named(self.publish)["Verify attestation"]
        self.assertNotIn("continue-on-error", step)
        self.assertEqual(
            step["env"],
            {
                "GH_TOKEN": "${{ secrets.GITHUB_TOKEN }}",
                "IMAGE": "${{ matrix.image }}",
                "DIGEST": "${{ steps.build.outputs.digest }}",
                "REPOSITORY": "${{ github.repository }}",
                "SOURCE_REF": "${{ github.ref }}",
                "SOURCE_SHA": "${{ github.sha }}",
            },
        )
        self.assertEqual(
            step["run"],
            'bash scripts/verify-image-attestation.sh "$IMAGE" "$DIGEST" "$REPOSITORY" "$SOURCE_REF" "$SOURCE_SHA"',
        )
        self.assertTrue(VERIFY_SCRIPT.is_file())
        self.assertTrue(os.access(VERIFY_SCRIPT, os.X_OK), "the verifier must be executable")

    def test_attestation_gate_cannot_be_skipped_or_softened(self) -> None:
        # The attest and verify steps form the publish gate. Neither may carry an `if`
        # (which could skip it), a `continue-on-error` (which could let it fail open), or
        # be replaced by an always()/failure() condition. Other steps are not constrained
        # here, because they carry legitimate event conditions or none at all.
        steps = steps_named(self.publish)
        for name in ("Attest build provenance", "Verify attestation"):
            with self.subTest(step=name):
                self.assertNotIn("if", steps[name])
                self.assertNotIn("continue-on-error", steps[name])
        self.assertNotIn("continue-on-error", self.publish)
        self.assertNotIn("continue-on-error", self.build)
        text = IMAGES.read_text(encoding="utf-8")
        self.assertNotIn("always()", text)
        self.assertNotIn("failure()", text)

    def test_the_digest_verified_is_the_digest_attested_and_pushed(self) -> None:
        self.assertEqual(steps_named(self.publish)["Build and push"]["id"], "build")
        self.assertEqual(
            steps_named(self.publish)["Attest build provenance"]["with"]["subject-digest"],
            "${{ steps.build.outputs.digest }}",
        )

    def test_run_blocks_never_interpolate_expressions(self) -> None:
        for job_name, job in self.data["jobs"].items():
            for step in job["steps"]:
                run = step.get("run")
                if run is None:
                    continue
                with self.subTest(job=job_name, step=step.get("name")):
                    self.assertNotIn("${{", run)

    def test_record_digest_uses_environment_indirection(self) -> None:
        step = steps_named(self.publish)["Record digest"]
        self.assertEqual(
            step["env"],
            {"IMAGE": "${{ matrix.image }}", "DIGEST": "${{ steps.build.outputs.digest }}"},
        )
        self.assertIn('echo "### $IMAGE"', step["run"])
        self.assertIn('echo "digest: $DIGEST"', step["run"])

    def test_publish_job_keeps_pinned_actions(self) -> None:
        for step in self.publish["steps"]:
            uses = step.get("uses")
            if uses is None:
                continue
            with self.subTest(uses=uses):
                self.assertRegex(uses, r"@[0-9a-f]{40}$")


class ImagePolicyWorkflowTests(unittest.TestCase):
    def test_policy_runs_for_image_inputs_on_pull_requests_and_main_pushes(self) -> None:
        events = triggers(load_yaml(IMAGE_POLICY))
        self.assertEqual(set(events), {"pull_request", "push", "workflow_dispatch"})
        self.assertIsNone(events["workflow_dispatch"])
        self.assertEqual(set(events["pull_request"]), {"paths"})
        paths = events["pull_request"]["paths"]
        self.assertEqual(events["push"], {"branches": ["main"], "paths": paths})
        files = (DEPENDABOT, IMAGE_POLICY, IMAGES, VERIFY_SCRIPT, VERIFY_DOC, IMAGES_DOC, BRANCH_DOC)
        expected = {path.relative_to(REPO_ROOT).as_posix() for path in files}
        expected.update({
            "apps/*/Dockerfile",
            "apps/*/package.json",
            "packages/*/package.json",
            "patches/**",
            "pnpm-workspace.yaml",
            "scripts/tests/test_image_*.py",
        })
        self.assertCountEqual(paths, expected)

    def test_policy_workflow_is_read_only_and_offline(self) -> None:
        data = load_yaml(IMAGE_POLICY)
        self.assertEqual(data["permissions"], {"contents": "read"})
        text = IMAGE_POLICY.read_text(encoding="utf-8")
        self.assertNotIn("secrets.", text)
        self.assertNotIn("id-token", text)
        self.assertNotIn("packages: write", text)
        job = data["jobs"]["tests"]
        self.assertEqual(job["name"], "Image policy tests")
        for step in job["steps"]:
            uses = step.get("uses")
            if uses is not None:
                with self.subTest(uses=uses):
                    self.assertRegex(uses, r"@[0-9a-f]{40}$")


class DependabotDockerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.data = load_yaml(DEPENDABOT)
        cls.updates = cls.data["updates"]
        cls.docker = [u for u in cls.updates if u["package-ecosystem"] == "docker"]

    def test_existing_ecosystems_are_preserved(self) -> None:
        ecosystems = [u["package-ecosystem"] for u in self.updates]
        self.assertEqual(ecosystems.count("npm"), 1)
        self.assertEqual(ecosystems.count("github-actions"), 1)

    def test_every_group_declares_patterns(self) -> None:
        # GitHub rejects a group that names only applies-to ("did not match one or more of
        # the required schemas"), so every group states which dependencies it contains.
        for update in self.updates:
            for group_name, group in (update.get("groups") or {}).items():
                with self.subTest(ecosystem=update["package-ecosystem"], group=group_name):
                    patterns = group.get("patterns")
                    self.assertIsInstance(patterns, list)
                    self.assertTrue(patterns, "a group needs at least one pattern")
                    self.assertTrue(all(isinstance(p, str) and p for p in patterns))

    def test_single_docker_entry_covers_each_pinned_dockerfile_directory(self) -> None:
        self.assertEqual(len(self.docker), 1)
        entry = self.docker[0]
        self.assertEqual(
            sorted(entry["directories"]),
            sorted(f"/{Path(path).parent.as_posix()}" for path in DOCKERFILES.values()),
        )
        for directory in entry["directories"]:
            self.assertTrue((REPO_ROOT / directory.lstrip("/") / "Dockerfile").is_file(), directory)

    def test_only_node_major_upgrades_are_ignored(self) -> None:
        # Minor and patch releases of Node 24 stay eligible, including the minor-line
        # security releases. Major upgrades are ignored, and must be a deliberate change.
        entry = self.docker[0]
        self.assertEqual(
            entry["ignore"],
            [{"dependency-name": "node", "update-types": ["version-update:semver-major"]}],
        )
        self.assertNotIn("version-update:semver-minor", str(entry["ignore"]))
        self.assertNotIn("version-update:semver-patch", str(entry["ignore"]))

    def test_base_image_updates_are_grouped_across_all_three_directories(self) -> None:
        # Without group-by, Dependabot opens one pull request per directory, and each one
        # would leave the other two Dockerfiles on the old base. The docs require all
        # directories to share one ecosystem and apply to version updates only.
        entry = self.docker[0]
        group = entry["groups"]["node-base-image"]
        self.assertEqual(group["group-by"], "dependency-name")
        self.assertEqual(group["applies-to"], "version-updates")
        self.assertEqual(group["patterns"], ["node"])
        self.assertEqual(len(entry["directories"]), len(DOCKERFILES))

    def test_no_broadening_or_auto_merge_keys(self) -> None:
        entry = self.docker[0]
        for key in ("allow", "registries", "versioning-strategy", "target-branch", "auto-merge"):
            with self.subTest(key=key):
                self.assertNotIn(key, entry)
        self.assertEqual(entry["schedule"], {"interval": "weekly", "day": "monday"})
        self.assertEqual(entry["groups"]["node-base-image"]["patterns"], ["node"])

    def test_every_dockerfile_base_is_a_pinned_node_24_digest(self) -> None:
        references = set()
        for image, path in DOCKERFILES.items():
            text = (REPO_ROOT / path).read_text(encoding="utf-8")
            froms = [line for line in text.splitlines() if line.startswith("FROM ")]
            with self.subTest(image=image):
                self.assertTrue(froms)
                for line in froms:
                    reference = line.split()[1]
                    # Stage references such as `base` or `build` have no tag or digest.
                    if ":" not in reference and "@" not in reference:
                        continue
                    self.assertTrue(base_reference_ok(reference), f"{path}: {line}")
                    references.add(reference)
        # Every Node base in every image is the same tag and digest, so one Dependabot
        # update moves all of them together.
        self.assertEqual(len(references), 1, references)

    def test_base_rule_accepts_eligible_node_24_updates(self) -> None:
        for good in (
            "node:24.18.0-bookworm-slim@sha256:" + "a" * 64,
            "node:24.18.1-bookworm-slim@sha256:" + "b" * 64,
            "node:24.22.1-bookworm-slim@sha256:" + "c" * 64,
            "node:24.22.2-bookworm-slim@sha256:" + "0" * 63 + "1",
        ):
            with self.subTest(reference=good):
                self.assertTrue(base_reference_ok(good))

    def test_base_rule_rejects_major_variant_digest_and_unpinned_changes(self) -> None:
        for bad in (
            "node:25.0.0-bookworm-slim@sha256:" + "a" * 64,
            "node:24.18.0-alpine@sha256:" + "a" * 64,
            "node:24.18.0-trixie-slim@sha256:" + "a" * 64,
            "node:24.18.0-bookworm@sha256:" + "a" * 64,
            "node:24.18-bookworm-slim@sha256:" + "a" * 64,
            "node:24.18.0-bookworm-slim",
            "node:24.18.0-bookworm-slim@sha256:" + "A" * 64,
            "node:24.18.0-bookworm-slim@sha256:" + "a" * 63,
            "node:latest",
            "node:24.18.0-bookworm-slim@sha256:" + "a" * 64 + "x",
        ):
            with self.subTest(reference=bad):
                self.assertFalse(base_reference_ok(bad))


class VerificationRunbookTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.verify_doc = VERIFY_DOC.read_text(encoding="utf-8")
        cls.images_doc = IMAGES_DOC.read_text(encoding="utf-8")
        cls.branch_doc = BRANCH_DOC.read_text(encoding="utf-8")

    def test_repository_name_matches_the_real_repository_in_every_command(self) -> None:
        for text in (self.verify_doc, self.images_doc):
            self.assertNotRegex(text, r"CompleteTech-Review/completetech-review(?![-\w])")
        self.assertIn(REPO, self.verify_doc)

    def test_runbook_documents_the_pinned_flags(self) -> None:
        for flag in (
            "--signer-workflow",
            "--source-ref",
            "--source-digest",
            "--cert-oidc-issuer",
            "--predicate-type",
        ):
            with self.subTest(flag=flag):
                self.assertIn(flag, self.verify_doc)
        self.assertIn("scripts/verify-image-attestation.sh", self.verify_doc)

    def test_tag_trigger_caveat_is_removed(self) -> None:
        self.assertNotIn("tag ref when release tagging", self.verify_doc)
        self.assertNotIn("tag ref", self.verify_doc)

    def test_registry_scope_is_documented(self) -> None:
        self.assertIn("read:packages", self.verify_doc)

    def test_certificate_wording_separates_san_from_issuer(self) -> None:
        self.assertNotIn("subject alternative name resolves to", self.verify_doc)
        self.assertIn("1.3.6.1.4.1.57264.1.8", self.verify_doc)
        self.assertIn("https://token.actions.githubusercontent.com", self.verify_doc)

    def test_manual_verification_requires_the_minimum_gh_version(self) -> None:
        # gh before 2.102.0 matches --signer-workflow by prefix only.
        self.assertIn("2.102.0", self.verify_doc)
        self.assertIn("gh 2.102.0 or later", self.verify_doc)

    def test_source_ref_grammar_is_documented_as_git_check_ref_format(self) -> None:
        # Compare on normalised whitespace: Markdown wraps lines, so a phrase can span a break.
        text = " ".join(self.verify_doc.split())
        self.assertIn("git check-ref-format", text)
        self.assertIn("after the images have already been pushed", text)
        # Only some shell metacharacters are valid ref names. The runbook must not say all are.
        self.assertNotIn("shell metacharacters are valid names", text)
        self.assertIn("`$`, `;`, `&`, `|`", text)
        for rejected in ("`*`", "`?`", "`[`"):
            with self.subTest(rejected=rejected):
                self.assertIn(rejected, text)

    def test_queued_publish_supersession_is_documented(self) -> None:
        self.assertIn("superseded", self.images_doc)
        self.assertIn("superseded", self.branch_doc)
        self.assertNotIn("main publishes are never cancelled", self.branch_doc)

    def test_publication_opt_in_and_nonpublishing_rollback_are_documented(self) -> None:
        images_text = " ".join(self.images_doc.split())
        branch_text = " ".join(self.branch_doc.split())
        verify_text = " ".join(self.verify_doc.split())
        self.assertIn("input defaults to `false`", images_text)
        self.assertIn("--ref main -F publish=true", images_text)
        self.assertIn("Do not run it during a nonpublishing campaign", images_text)
        self.assertIn("Reverting the guard itself", images_text)
        self.assertIn("input defaults to `false`", branch_text)
        self.assertIn("does not verify the new dispatch gate", branch_text)
        self.assertIn("input defaults to `false`", verify_text)
        self.assertIn("other branches and tags cannot enter its publish job", verify_text)

    def test_workflow_comment_does_not_overclaim_publish_completion(self) -> None:
        text = IMAGES.read_text(encoding="utf-8")
        self.assertNotIn("A main push or a workflow_dispatch publish is never cancelled", text)
        self.assertIn("superseded", text)

    def test_node_base_update_policy_and_companion_pins_are_documented(self) -> None:
        self.assertIn("companion", self.images_doc)
        for pin in (".node-version", ".nvmrc", "paseo.json"):
            with self.subTest(pin=pin):
                self.assertIn(pin, self.images_doc)
        self.assertIn("not managed by Dependabot", self.images_doc)

    def test_completion_record_links_the_observed_live_evidence(self) -> None:
        section = self.branch_doc.split("## Completion record for #914", 1)[1].split("\n## ", 1)[0]
        required, _, optional = section.partition("Optional, not part of #914 completion")
        self.assertTrue(required and optional, "required and optional parts must both exist")
        for link in (
            "actions/runs/42725244176)",
            "actions/runs/42725244176/job/129529081776)",
            "actions/runs/42725244176/job/129529082075)",
            "actions/runs/42725244176/job/129529082096)",
            "actions/runs/42725251253)",
            "pull/1037)",
            "2666367c551b0742a0c3c2e55f162788c512f490",
            "ea3c20303b0adbd75f477695f4e52f5ea98da403",
        ):
            with self.subTest(link=link):
                self.assertIn(link, required)
        for tag_and_digest in ("node:24.18.0-bookworm-slim@sha256:6f7b03f7", "node:24.22.2-bookworm-slim@sha256:01d566e8"):
            with self.subTest(tag_and_digest=tag_and_digest):
                self.assertIn(tag_and_digest, required)
        self.assertIn("Not observed, and not claimed", required)
        self.assertIn("unchanged tag", required)

    def test_optional_items_are_separate_from_required_completion(self) -> None:
        section = self.branch_doc.split("## Completion record for #914", 1)[1].split("\n## ", 1)[0]
        required, _, optional = section.partition("Optional, not part of #914 completion")
        for item in ("merge-method", "drift alarm", "Manual dispatch", "Bot pull request merge"):
            with self.subTest(item=item):
                self.assertIn(item, optional)
                self.assertNotIn(item, required)

    def test_star_run_rule_is_documented_as_a_guard_subset_limit(self) -> None:
        self.assertIn("three or more consecutive `*`", self.branch_doc)
        self.assertNotIn("triple-star guard limitation", self.branch_doc)


if __name__ == "__main__":
    sys.exit(unittest.main(verbosity=2))
