"""Check the standalone design artifact and its local navigation."""
from html.parser import HTMLParser
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
PAGE = ROOT / "docs/design/dashboard-wireframes.html"


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids = []
        self.links = []
        self.sections = 0
        self.main = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if "id" in attrs:
            self.ids.append(attrs["id"])
        if tag == "a":
            self.links.append(attrs.get("href", ""))
        if tag == "main":
            self.main = attrs
        if tag == "section":
            self.sections += 1


class DashboardWireframes(unittest.TestCase):
    def test_navigation_and_states(self):
        text = PAGE.read_text()
        page = Page()
        page.feed(text)
        self.assertEqual(page.links[0], "#main-content")
        self.assertEqual(page.main.get("id"), "main-content")
        self.assertEqual(page.main.get("tabindex"), "-1")
        self.assertEqual(page.sections, 13)
        self.assertEqual(len(page.ids), len(set(page.ids)))
        for state in ("Loading", "Empty", "Error"):
            self.assertEqual(text.count(f"<h4>{state}</h4>"), 13)
        self.assertIn('aria-label="Surface index"', text)
        self.assertIn('lang="en"', text)
        for href in page.links:
            path, _, fragment = href.partition("#")
            if path:
                self.assertFalse(fragment, "local source documents are not rendered HTML")
                self.assertTrue((PAGE.parent / path).is_file(), href)
            elif fragment:
                self.assertIn(fragment, page.ids)
            else:
                self.fail("empty link")


if __name__ == "__main__":
    unittest.main()
