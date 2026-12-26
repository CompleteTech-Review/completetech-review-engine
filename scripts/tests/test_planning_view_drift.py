import copy
import json
import sys
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))

from planning_view_drift import compare_views, load_registry  # noqa: E402


class ViewDriftTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.registry = load_registry(ROOT / 'planning/views.yaml')

    def inventory(self):
        fields = ('name', 'layout', 'filter', 'group_by', 'vertical_group_by',
                  'sort_by', 'visible_fields')
        return {'complete': True, 'views': [
            {key: copy.deepcopy(view[key]) for key in fields if key in view}
            for view in self.registry['views']
        ]}

    def test_current_registry_matches_and_ignores_extra_views(self):
        capture = self.inventory()
        capture['views'].append({'name': 'An unrelated view', 'layout': 'board'})
        result = compare_views(self.registry, capture)
        self.assertEqual(result['status'], 'verified')
        self.assertEqual(result['missing_views'], [])
        self.assertEqual(result['divergent_settings'], [])
        self.assertEqual(result['unobserved_fields'], [])

    def test_missing_view_and_divergence_are_distinct(self):
        capture = self.inventory()
        missing = capture['views'].pop()['name']
        capture['views'][0]['filter'] = 'different'
        result = compare_views(self.registry, capture)
        self.assertEqual(result['status'], 'drift')
        self.assertEqual(result['missing_views'], [missing])
        self.assertEqual(result['divergent_settings'], [
            {'view': capture['views'][0]['name'], 'field': 'filter',
             'expected': '', 'observed': 'different'}])

    def test_layout_does_not_imply_sort_observed(self):
        capture = self.inventory()
        del capture['views'][0]['sort_by']
        result = compare_views(self.registry, capture)
        self.assertEqual(result['status'], 'unverified')
        self.assertIn({'view': capture['views'][0]['name'], 'field': 'sort_by'},
                      result['unobserved_fields'])
        self.assertEqual(result['divergent_settings'], [])

    def test_partial_capture_never_proves_missing(self):
        capture = self.inventory()
        capture['complete'] = False
        capture['views'].pop()
        capture['views'][0]['layout'] = 'board'
        result = compare_views(self.registry, capture)
        self.assertEqual(result['status'], 'unverified')
        self.assertEqual(result['missing_views'], [])
        self.assertTrue(result['divergent_settings'])

    def test_duplicate_names_are_ambiguous_even_when_equal(self):
        capture = self.inventory()
        capture['views'].append(copy.deepcopy(capture['views'][0]))
        capture['views'].pop(1)
        result = compare_views(self.registry, capture)
        self.assertEqual(result['status'], 'unverified')
        self.assertIn(capture['views'][0]['name'], result['ambiguous_names'])
        self.assertEqual(result['missing_views'], [])

    def test_invalid_inventory_and_duplicate_registry_rejected(self):
        for capture in ({'views': []}, {'complete': 1, 'views': []},
                        {'complete': True, 'views': [{'layout': 'table'}]},
                        {'complete': True, 'views': 'bad'}):
            with self.subTest(capture=capture), self.assertRaises(ValueError):
                compare_views(self.registry, capture)
        registry = copy.deepcopy(self.registry)
        registry['views'].append(copy.deepcopy(registry['views'][0]))
        with self.assertRaises(ValueError):
            compare_views(registry, self.inventory())

    def test_cli_partial_and_invalid_capture(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'inventory.json'
            path.write_text(json.dumps({'complete': False, 'views': []}))
            command = [sys.executable, '-B', str(ROOT / 'scripts/planning_view_drift.py'),
                       str(ROOT / 'planning/views.yaml'), str(path)]
            result = subprocess.run(command, text=True, capture_output=True, check=False)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(json.loads(result.stdout)['status'], 'unverified')
            path.write_text('{"complete": true, "complete": false, "views": []}')
            result = subprocess.run(command, text=True, capture_output=True, check=False)
            self.assertEqual(result.returncode, 2)
            self.assertEqual(result.stdout, '')

    def test_null_is_reported_value_not_missing(self):
        capture = self.inventory()
        capture['views'][0]['sort_by'] = None
        result = compare_views(self.registry, capture)
        self.assertEqual(result['status'], 'drift')
        self.assertIsNone(result['divergent_settings'][0]['observed'])


if __name__ == '__main__':
    unittest.main()
