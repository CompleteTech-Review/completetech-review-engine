"""Check that the reconstructed specification figures and exports stay in sync."""
import re
import shutil
import struct
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIGURES = ROOT / "docs/figures"
SPEC_FIGURES = ROOT / "docs/spec/figures"
NUMBERS = ("00", "05", *(f"{number:02}" for number in range(8, 17)))
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def normalize(text):
    """Ignore formatting whitespace while keeping words and punctuation meaningful."""
    return " ".join(text.split())


def markdown_description(path):
    lines = path.read_text(encoding="utf-8").splitlines()
    heading = next(line[2:].strip() for line in lines if line.startswith("# "))
    paragraph = []
    after_heading = False
    for line in lines:
        if line.startswith("# "):
            after_heading = True
            continue
        if after_heading:
            if not line.strip():
                if paragraph:
                    break
                continue
            paragraph.append(line.strip())
    title = re.sub(r"^Figure\s+\d+\s*[·—-]\s*", "", heading)
    return normalize(title), normalize(" ".join(paragraph))


def source_accessible_text(path):
    source = path.read_text(encoding="utf-8")
    title = re.search(r"^\s*accTitle:\s*(.*?)\s*$", source, re.MULTILINE)
    description = re.search(r"^\s*accDescr:\s*(.*?)\s*$", source, re.MULTILINE)
    if not title or not description:
        return None, None
    return normalize(title.group(1)), normalize(description.group(1))


def svg_accessible_text(path):
    root = ET.parse(path).getroot()
    title = root.find("{*}title")
    description = root.find("{*}desc")
    if title is None or description is None:
        return None, None
    return normalize("".join(title.itertext())), normalize("".join(description.itertext()))


def validate_figures(root):
    figures = root / "docs/figures"
    spec_figures = root / "docs/spec/figures"
    errors = []

    def error(number, path, message):
        errors.append(f"Figure {number} {path.relative_to(root)}: {message}")

    index = figures / "README.md"
    index_text = index.read_text(encoding="utf-8")
    rows = {}
    for line in index_text.splitlines():
        match = re.match(r"^\|\s*(\d{2})\s*\|(.+)$", line)
        if match:
            rows[match.group(1)] = match.group(2)

    for number in NUMBERS:
        expected = {
            "specification": (spec_figures / f"{number}.md", f"../spec/figures/{number}.md"),
            "source": (figures / f"{number}.mmd", f"{number}.mmd"),
            "svg": (figures / f"{number}.svg", f"{number}.svg"),
            "png": (figures / f"{number}.png", f"{number}.png"),
        }
        row = rows.get(number)
        if row is None:
            error(number, index, "missing figure index row")
        else:
            links = re.findall(r"\[[^]]+\]\(([^)]+)\)", row)
            for label, target in (("specification", expected["specification"][1]),
                                  ("Mermaid", expected["source"][1]),
                                  ("SVG", expected["svg"][1]),
                                  ("PNG", expected["png"][1])):
                if target not in links:
                    error(number, index, f"{label} link must target {target}")
                elif not (index.parent / target).is_file():
                    error(number, index, f"{label} link does not resolve: {target}")

        paths = {name: pair[0] for name, pair in expected.items()}
        for name, path in paths.items():
            if not path.is_file():
                error(number, path, f"missing {name}")
        if not all(path.is_file() for path in paths.values()):
            continue

        markdown_title, markdown_descr = markdown_description(paths["specification"])
        source_title, source_descr = source_accessible_text(paths["source"])
        svg_title, svg_descr = svg_accessible_text(paths["svg"])
        for label, actual, wanted, path in (
            ("source title", source_title, f"Figure {number} — {markdown_title}", paths["source"]),
            ("SVG title", svg_title, f"Figure {number} — {markdown_title}", paths["svg"]),
        ):
            if actual != normalize(wanted):
                error(number, path, f"{label} does not match specification title")
        for label, actual, path in (("source description", source_descr, paths["source"]),
                                    ("SVG description", svg_descr, paths["svg"])):
            if actual != markdown_descr:
                error(number, path, f"{label} does not match specification description")

        png = paths["png"]
        data = png.read_bytes()
        if len(data) < 24 or data[:8] != PNG_SIGNATURE or data[12:16] != b"IHDR":
            error(number, png, "invalid PNG signature or truncated header")
        else:
            width, height = struct.unpack(">II", data[16:24])
            if width <= 0 or height <= 0:
                error(number, png, f"PNG dimensions must be positive, got {width}x{height}")
    return errors


class SpecFigures(unittest.TestCase):
    def test_index_exports_and_accessible_text(self):
        self.assertEqual(validate_figures(ROOT), [])

    def test_negative_fixtures_name_the_affected_number_and_path(self):
        cases = (
            ("05", "docs/figures/05.png", lambda root: (root / "docs/figures/05.png").unlink(), "missing png"),
            ("08", "docs/figures/README.md", lambda root: (root / "docs/figures/README.md").write_text(
                (root / "docs/figures/README.md").read_text().replace("[SVG](08.svg)", "[SVG](09.svg)")),
             "SVG link must target 08.svg"),
            ("09", "docs/figures/09.svg", lambda root: (root / "docs/figures/09.svg").write_text(
                (root / "docs/figures/09.svg").read_text().replace(
                    "Report drift without writing", "Report outdated drift without writing", 1)),
             "SVG description does not match"),
        )
        for number, relative, mutate, expected in cases:
            with self.subTest(number=number, path=relative), tempfile.TemporaryDirectory() as temp:
                fixture = Path(temp)
                shutil.copytree(FIGURES, fixture / "docs/figures")
                shutil.copytree(SPEC_FIGURES, fixture / "docs/spec/figures")
                mutate(fixture)
                errors = validate_figures(fixture)
                matching = [item for item in errors if f"Figure {number} {relative}" in item]
                self.assertTrue(matching, errors)
                self.assertTrue(any(expected in item for item in matching), matching)


if __name__ == "__main__":
    unittest.main()
