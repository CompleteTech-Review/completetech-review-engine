"""Check the documentation-only scope issue form using local YAML."""

import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
EXAMPLE = ROOT / "docs/examples/scope-a-project.issue-form.yml"


class ScopeIssueFormTests(unittest.TestCase):
    def test_example_collects_only_the_three_scope_answers(self):
        form = yaml.safe_load(EXAMPLE.read_text(encoding="utf-8"))
        self.assertIsInstance(form, dict, "The example must be a YAML mapping")
        self.assertEqual(
            set(form), {"name", "description", "body"},
            "The example must contain only display metadata and questions",
        )
        self.assertEqual(form["name"], "Scope a project")
        self.assertIsInstance(form["description"], str)
        self.assertTrue(form["description"].strip(), "The form needs a description")

        questions = (
            ("what-to-build", "What should we build?"),
            ("intended-users", "Who will use it?"),
            ("existing-decisions", "What is already decided?"),
        )
        body = form["body"]
        self.assertIsInstance(body, list, "The form body must be a list")
        self.assertEqual(len(body), len(questions), "The form needs exactly three questions")

        for field, (field_id, label) in zip(body, questions):
            with self.subTest(field=field_id):
                self.assertIsInstance(field, dict)
                self.assertEqual(set(field), {"type", "id", "attributes", "validations"})
                self.assertEqual(field["id"], field_id)
                self.assertEqual(field["type"], "textarea")
                validations = field["validations"]
                self.assertIsInstance(validations, dict)
                self.assertEqual(set(validations), {"required"})
                self.assertIs(validations["required"], True, "Each answer must be required")

                attributes = field["attributes"]
                self.assertIsInstance(attributes, dict)
                self.assertEqual(
                    set(attributes), {"label", "description", "placeholder"},
                    "Example text belongs in a placeholder and must not prefill the answer",
                )
                self.assertEqual(attributes["label"], label)
                self.assertIsInstance(attributes["description"], str)
                self.assertTrue(attributes["description"].strip(), "Describe what to enter")
                self.assertIsInstance(attributes["placeholder"], str)
                self.assertRegex(
                    attributes["placeholder"], r"^Example: \S",
                    "Mark each synthetic placeholder as an example",
                )
