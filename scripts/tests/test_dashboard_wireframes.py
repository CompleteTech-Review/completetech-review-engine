"""Check the standalone design artifact and its local navigation."""
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path
import unittest
import shutil
import subprocess
import tempfile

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

    @unittest.skipUnless(shutil.which("google-chrome"), "Chrome unavailable")
    def test_narrow_reflow(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "page.html").write_text(PAGE.read_text())
            (root / "probe.html").write_text(
                "<iframe width=320 height=800 src=page.html></iframe>"
                "<iframe width=1280 height=800 src=page.html></iframe>"
                "<script>let n=0; for(const f of document.querySelectorAll('iframe')) "
                "f.onload=()=>{if(++n===2) for(const x of document.querySelectorAll('iframe')) "
                "{let d=x.contentDocument.documentElement; "
                "document.body.append(`width:${d.clientWidth},scroll:${d.scrollWidth};`)}};</script>"
            )
            result = subprocess.run(
                [shutil.which("google-chrome"), "--headless", "--no-sandbox", "--disable-gpu",
                 "--disable-background-networking", "--allow-file-access-from-files",
                 f"--user-data-dir={root / 'profile'}", "--virtual-time-budget=3000",
                 "--dump-dom", (root / "probe.html").as_uri()],
                check=True, capture_output=True, text=True, timeout=30,
            )
            import re
            widths = re.findall(r"width:(\d+),scroll:(\d+);", result.stdout)
            self.assertEqual(len(widths), 2)
            self.assertLessEqual(int(widths[0][0]), 320)
            self.assertGreater(int(widths[1][0]), 1000)
            for client, scroll in widths:
                self.assertEqual(client, scroll)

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
