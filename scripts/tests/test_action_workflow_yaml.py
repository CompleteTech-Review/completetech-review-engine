"""Structural and safety checks for the copyable Action workflows."""

from __future__ import annotations

import pathlib
import re
import unittest

import yaml


GUIDE = pathlib.Path(__file__).resolve().parents[2] / "docs/action/README.md"
EXPECTED_COMMANDS = {
    "Node": ["npm ci", "npm test"],
    "Python": ["python3 -m unittest discover -s tests -t ."],
    "Go": ["go test ./..."],
    "Java": ["mvn --batch-mode test"],
    "Rust": ["cargo test --workspace"],
}
CHECKOUT = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1"
COMPANION = (
    "CompleteTech-Review/completetech-review-action@"
    "022450e355b1c3f33ba0f56c5d283c0cc0f5b7a6"
)


class WorkflowLoader(yaml.SafeLoader):
    """Use YAML 1.2-like string handling for Actions' bare `on` key."""


WorkflowLoader.yaml_implicit_resolvers = {
    initial: [
        (tag, regexp)
        for tag, regexp in resolvers
        if tag != "tag:yaml.org,2002:bool"
    ]
    for initial, resolvers in yaml.SafeLoader.yaml_implicit_resolvers.items()
}
WorkflowLoader.add_implicit_resolver(
    "tag:yaml.org,2002:bool", re.compile(r"^(?:true|True|TRUE|false|False|FALSE)$"), "tTfF"
)


def _construct_unique_mapping(loader: WorkflowLoader, node: yaml.MappingNode, deep: bool = False) -> dict:
    mapping = {}
    for key_node, value_node in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in mapping:
            raise ValueError(f"duplicate YAML key: {key}")
        mapping[key] = loader.construct_object(value_node, deep=deep)
    return mapping


WorkflowLoader.add_constructor(
    yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _construct_unique_mapping
)


def extract_examples(markdown: str) -> dict[str, str]:
    sections = re.split(r"(?m)^## (Node|Python|Go|Java|Rust)\s*$", markdown)
    examples = {}
    for ecosystem, section in zip(sections[1::2], sections[2::2]):
        blocks = re.findall(r"```yaml\n(.*?)\n```", section, re.DOTALL)
        if len(blocks) != 1:
            raise ValueError(f"{ecosystem} must contain exactly one YAML example")
        examples[ecosystem] = blocks[0]
    return examples


def validate_workflow(source: str, ecosystem: str) -> None:
    workflow = yaml.load(source, Loader=WorkflowLoader)
    if not isinstance(workflow, dict):
        raise ValueError("workflow must be a YAML mapping")
    if workflow.get("on") != ["pull_request"]:
        raise ValueError("workflow must run only on pull_request")
    if workflow.get("permissions") != {"contents": "read"}:
        raise ValueError("workflow permissions must be exactly contents: read")
    if set(workflow) != {"name", "on", "permissions", "jobs"}:
        raise ValueError("unexpected workflow-level key")
    jobs = workflow.get("jobs")
    if not isinstance(jobs, dict) or set(jobs) != {"test"}:
        raise ValueError("workflow must contain exactly the test job")
    job = jobs["test"]
    if job.get("runs-on") != "ubuntu-latest" or set(job) != {"runs-on", "steps"}:
        raise ValueError("test job has unexpected configuration")
    steps = job["steps"]
    if not isinstance(steps, list) or len(steps) != 3:
        raise ValueError("workflow must have checkout, test, and dry-run steps")

    checkout, test, action = steps
    if checkout.get("uses") != CHECKOUT or checkout.get("with") != {"persist-credentials": False}:
        raise ValueError("checkout must be immutable and disable credential persistence")
    if set(checkout) != {"uses", "with"}:
        raise ValueError("checkout step has unexpected configuration")
    if test.get("name") != "Run tests" or set(test) != {"name", "run"}:
        raise ValueError("test step has unexpected configuration")
    commands = [line.strip() for line in test["run"].splitlines() if line.strip()]
    if commands != EXPECTED_COMMANDS[ecosystem]:
        raise ValueError(f"unexpected {ecosystem} test commands or order")
    if action.get("name") != "CompleteTech Review dry run" or action.get("uses") != COMPANION:
        raise ValueError("companion Action must follow tests at its immutable reference")
    allowed_action_keys = {"name", "uses", "with"}
    if not set(action).issubset(allowed_action_keys):
        raise ValueError("companion step has a condition or failure bypass")
    inputs = action.get("with", {})
    if inputs not in ({}, {"dry-run": "true", "tools": "none", "evidence-tiers": "0"}):
        raise ValueError("companion step must remain in dry-run mode without uploads")


def example_for(ecosystem: str) -> str:
    return extract_examples(GUIDE.read_text(encoding="utf-8"))[ecosystem]


class ActionWorkflowYamlTests(unittest.TestCase):
    def test_all_five_examples_are_valid_and_safe(self) -> None:
        examples = extract_examples(GUIDE.read_text(encoding="utf-8"))
        self.assertEqual(list(examples), ["Node", "Python", "Go", "Java", "Rust"])
        for ecosystem, source in examples.items():
            with self.subTest(ecosystem=ecosystem):
                validate_workflow(source, ecosystem)

    def test_rejects_duplicate_keys(self) -> None:
        source = example_for("Node").replace(
            "permissions:\n  contents: read", "permissions:\n  contents: read\n  contents: write"
        )
        self.assert_rejected(source, "Node")

    def test_rejects_bad_indentation(self) -> None:
        source = example_for("Go").replace("      - name: Run tests", "     - name: Run tests")
        self.assert_rejected(source, "Go")

    def test_rejects_swapped_commands(self) -> None:
        source = example_for("Node").replace("npm ci\n          npm test", "npm test\n          npm ci")
        self.assert_rejected(source, "Node")

    def test_rejects_broadened_permissions(self) -> None:
        source = example_for("Rust").replace("contents: read", "contents: write")
        self.assert_rejected(source, "Rust")

    def test_rejects_floating_checkout_reference(self) -> None:
        source = re.sub(r"actions/checkout@[0-9a-f]{40}", "actions/checkout@v4", example_for("Java"))
        self.assert_rejected(source, "Java")

    def test_rejects_floating_companion_reference(self) -> None:
        source = re.sub(
            r"completetech-review-action@[0-9a-f]{40}",
            "completetech-review-action@main",
            example_for("Python"),
        )
        self.assert_rejected(source, "Python")

    def test_rejects_failure_bypass_and_upload_enablement(self) -> None:
        source = example_for("Go").replace(
            "      - name: Run tests", "      - continue-on-error: true\n        name: Run tests"
        )
        self.assert_rejected(source, "Go")
        source = example_for("Rust").replace(
            "        uses: CompleteTech-Review/", "        with:\n          dry-run: 'false'\n        uses: CompleteTech-Review/"
        )
        self.assert_rejected(source, "Rust")

    def assert_rejected(self, source: str, ecosystem: str) -> None:
        with self.assertRaises((ValueError, yaml.YAMLError)):
            validate_workflow(source, ecosystem)


if __name__ == "__main__":
    unittest.main()
