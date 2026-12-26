import pathlib
import re
import subprocess
import sys
import tempfile
import unittest


GUIDE = pathlib.Path(__file__).resolve().parents[2] / "docs/action/README.md"


class ActionExamplesTest(unittest.TestCase):
    def test_checkout_does_not_persist_credentials(self):
        guide = GUIDE.read_text()
        blocks = re.findall(r"```yaml\n(.*?)\n```", guide, re.DOTALL)
        self.assertEqual(len(blocks), 5)
        for block in blocks:
            with self.subTest(workflow=block.splitlines()[0]):
                self.assertRegex(
                    block,
                    r"(?m)^      - uses: actions/checkout@[^\n]+\n"
                    r"        with:\n          persist-credentials: false$",
                )
        self.assertIn("automatic read-only", guide)
        self.assertIn("later test steps", guide)

    def test_python_discovery_prerequisites(self):
        guide = GUIDE.read_text()
        python_section = guide.split("## Python\n", 1)[1].split("## Go\n", 1)[0]
        self.assertIn("test*.py", python_section)
        self.assertIn("__init__.py", python_section)
        self.assertIn("`__init__.py` in `tests`", python_section)
        self.assertRegex(python_section, r"nested test director(?:y|ies)")
        self.assertIn("project's test command", python_section)
        self.assertIn("python3 -m unittest discover -s tests", python_section)

    def test_python_example_supports_package_relative_imports(self):
        guide = GUIDE.read_text()
        section = guide.split("## Python\n", 1)[1].split("## Go\n", 1)[0]
        command = re.search(r"(?m)^          (python3 -m unittest discover .+)$", section)
        self.assertIsNotNone(command)
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            tests = root / "tests"
            tests.mkdir()
            (tests / "__init__.py").write_text("")
            (tests / "helpers.py").write_text("VALUE = 42\n")
            (tests / "test_example.py").write_text(
                "import unittest\nfrom .helpers import VALUE\n"
                "class Example(unittest.TestCase):\n"
                "    def test_value(self):\n        self.assertEqual(VALUE, 42)\n"
            )
            result = subprocess.run(
                [sys.executable, *command.group(1).split()[1:]],
                cwd=root, capture_output=True, text=True, check=False,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("Ran 1 test", result.stderr)


if __name__ == "__main__":
    unittest.main()
