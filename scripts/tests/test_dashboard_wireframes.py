"""Check the standalone design artifact and its local navigation."""
from collections import Counter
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
        self.states = {}
        self.current_section = None
        self.heading = None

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
            self.current_section = attrs.get("id")
            self.states[self.current_section] = []
        if tag == "h4" and self.current_section is not None:
            self.heading = ""

    def handle_data(self, data):
        if self.heading is not None:
            self.heading += data

    def handle_endtag(self, tag):
        if tag == "h4" and self.heading is not None:
            self.states[self.current_section].append(self.heading.strip())
            self.heading = None
        if tag == "section":
            self.current_section = None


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
        self.assertNotIn(None, page.states)
        self.assertEqual(len(page.states), 13)
        for surface, states in page.states.items():
            with self.subTest(surface=surface):
                self.assertEqual(Counter(states), Counter(("Loading", "Empty", "Error")))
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

    def test_reflow_css_invariants(self):
        text = PAGE.read_text()
        def has_reflow_rules(css):
            return all(rule in css for rule in (
                "minmax(min(100%, 12rem), 1fr)",
                "min-width: 0;",
                "overflow-x: auto;",
                "overflow-wrap: anywhere;",
            ))
        self.assertTrue(has_reflow_rules(text))
        for rule in ("minmax(min(100%, 12rem), 1fr)", "min-width: 0;",
                     "overflow-x: auto;", "overflow-wrap: anywhere;"):
            with self.subTest(missing=rule):
                self.assertFalse(has_reflow_rules(text.replace(rule, "")))

    def test_duplicate_cannot_mask_missing_state(self):
        page = Page()
        page.feed("<section id='one'><h4>Loading</h4><h4>Empty</h4>"
                  "<h4>Error</h4><h4>Error</h4></section>"
                  "<section id='two'><h4>Loading</h4><h4>Empty</h4></section>")
        expected = Counter(("Loading", "Empty", "Error"))
        self.assertNotEqual(Counter(page.states["one"]), expected)
        self.assertNotEqual(Counter(page.states["two"]), expected)


if __name__ == "__main__":
    unittest.main()
