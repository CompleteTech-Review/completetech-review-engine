import copy
import json
import sys
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))

from ctr_plan import ManifestError  # noqa: E402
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

    def test_duplicate_extra_views_do_not_affect_complete_capture(self):
        for omit_view in (False, True):
            with self.subTest(omit_view=omit_view):
                capture = self.inventory()
                missing = [capture['views'].pop()['name']] if omit_view else []
                capture['views'].extend([{'name': 'Extra'}, {'name': 'Extra'}])
                result = compare_views(self.registry, capture)
                self.assertEqual(result['ambiguous_names'], [])
                self.assertEqual(result['missing_views'], missing)
                self.assertEqual(result['status'], 'drift' if omit_view else 'verified')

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

    def test_cli_rejects_nonfinite_numbers_without_output(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'inventory.json'
            registry = Path(directory) / 'registry.json'
            registry.write_text(json.dumps(self.registry))
            command = [sys.executable, '-B', str(ROOT / 'scripts/planning_view_drift.py'),
                       str(registry), str(path)]
            for token in ('NaN', 'Infinity', '-Infinity', '1e400', '-1e400'):
                for location in ('extra', 'filter'):
                    capture = self.inventory()
                    if location == 'extra':
                        capture['extra'] = 'NONFINITE'
                    else:
                        capture['views'][0]['filter'] = 'NONFINITE'
                    path.write_text(json.dumps(capture).replace('"NONFINITE"', token))
                    with self.subTest(token=token, location=location):
                        result = subprocess.run(command, text=True, capture_output=True, check=False)
                        self.assertEqual(result.returncode, 2)
                        self.assertEqual(result.stdout, '')
                        self.assertIn('error:', result.stderr)

            # A nonfinite registry value must not escape through the report either.
            changed_registry = copy.deepcopy(self.registry)
            changed_registry['views'][0]['filter'] = float('nan')
            registry.write_text(json.dumps(changed_registry))
            path.write_text(json.dumps(self.inventory()))
            result = subprocess.run(command, text=True, capture_output=True, check=False)
            self.assertEqual(result.returncode, 2)
            self.assertEqual(result.stdout, '')
            self.assertIn('error:', result.stderr)

    def test_cli_numeric_round_trip(self):
        cases = (
            ('registry.json', '1e-400', '0.0', 2),
            ('registry.json', '0.0', '1e-400', 2),
            ('registry.json', '-0.0', '-1E-400', 2),
            ('registry.yaml', '1.0e-400', '0.0', 2),
            ('registry.json', '1.0000000000000001', '1.0', 2),
            ('registry.json', '0e-400', '0.0', 0),
            ('registry.json', '5e-324', '5e-324', 0),
            ('registry.yaml', '0.10', '0.1', 0),
            ('registry.yaml', '-1:02.50', '-62.5', 0),
            ('registry.yaml', '0:00.' + '0' * 400 + '1', '0.0', 2),
            ('registry.json', '0.0', '1e-999999999999999999999999', 2),
        )
        with tempfile.TemporaryDirectory() as directory:
            capture = Path(directory) / 'inventory.json'
            for filename, expected, observed, code in cases:
                with self.subTest(filename=filename, expected=expected, observed=observed):
                    registry = Path(directory) / filename
                    registry.write_text('{"views":[{"name":"A","filter":' + expected + '}]}')
                    capture.write_text('{"complete":true,"views":[{"name":"A","filter":'
                                       + observed + '}]}')
                    result = subprocess.run(
                        [sys.executable, '-B', str(ROOT / 'scripts/planning_view_drift.py'),
                         str(registry), str(capture)], text=True, capture_output=True)
                    self.assertEqual(result.returncode, code)
                    if code == 2:
                        self.assertEqual(result.stdout, '')
                        self.assertIn('error:', result.stderr)
                        self.assertNotIn('Traceback', result.stderr)
                    else:
                        self.assertEqual(json.loads(result.stdout)['status'], 'verified')

    def test_cli_yaml_surrogate_pair_matches_json_character(self):
        with tempfile.TemporaryDirectory() as directory:
            registry = Path(directory) / 'registry.yaml'
            registry.write_text(
                r'views: [{name: "\uD83D\uDE80", filter: "\uD800"}]', encoding='utf-8')
            capture = Path(directory) / 'capture.json'
            capture.write_text(
                r'{"complete": true, "views": [{"name": "🚀", "filter": "\ud800"}]}',
                encoding='utf-8')
            result = subprocess.run(
                [sys.executable, '-B', str(ROOT / 'scripts/planning_view_drift.py'),
                 str(registry), str(capture)], text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr or result.stdout)
            self.assertEqual(json.loads(result.stdout)['status'], 'verified')

    def test_cli_rejects_duplicate_registry_keys(self):
        cases = {
            'registry.yaml': [
                'views:\n  - name: A\n  - name: A\nviews: []\n',
                'views:\n  - name: A\n    filter: one\n    filter: two\n',
                r'views: [{name: A, filter: {"\uD83D\uDE80": one, "🚀": two}}]',
            ],
            'registry.json': [
                '{"views": [{"name":"A"},{"name":"A"}], "views": []}',
                '{"views": [{"name":"A", "filter":"one", "filter":"two"}]}',
                r'{"views": [{"name":"A", "filter":{"\uD83D\uDE80":1, "🚀":2}}]}',
            ],
        }
        with tempfile.TemporaryDirectory() as directory:
            capture = Path(directory) / 'capture.json'
            capture.write_text('{"complete": true, "views": []}')
            for filename, documents in cases.items():
                registry = Path(directory) / filename
                for document in documents:
                    with self.subTest(filename=filename, document=document):
                        registry.write_text(document, encoding='utf-8')
                        result = subprocess.run(
                            [sys.executable, '-B', str(ROOT / 'scripts/planning_view_drift.py'),
                             str(registry), str(capture)], text=True, capture_output=True)
                        self.assertEqual(result.returncode, 2)
                        self.assertEqual(result.stdout, '')
                        self.assertIn('duplicate JSON key', result.stderr)

    def test_cli_rejects_malformed_yaml(self):
        with tempfile.TemporaryDirectory() as directory:
            registry = Path(directory) / 'registry.yaml'
            capture = Path(directory) / 'capture.json'
            capture.write_text('{"complete": true, "views": []}')
            scalars = ('!!bool maybe', "!!int ''", "!!float ''", '!!timestamp bad',
                       r'"\UFFFFFFFF"', r'"\U00110000"', '!!int invalid')
            documents = [f'views: [{{name: A, filter: {scalar}}}]' for scalar in scalars]
            documents.extend(['views: [!!map [foo]]', 'views: [!!map foo]',
                              'views: [{name: A, filter: !!timestamp {=: "2026-01-01"}}]',
                              'views: [{name: A, filter: !!set [foo]}]'])
            for document in documents:
                with self.subTest(document=document):
                    registry.write_text(document)
                    result = subprocess.run(
                        [sys.executable, '-B', str(ROOT / 'scripts/planning_view_drift.py'),
                         str(registry), str(capture)], text=True, capture_output=True)
                    self.assertEqual(result.returncode, 2)
                    self.assertEqual(result.stdout, '')
                    self.assertIn('not valid YAML', result.stderr)
                    self.assertNotIn('Traceback', result.stderr)

    def test_yaml_parser_recursion_error(self):
        with patch('planning_view_drift.yaml.load', side_effect=RecursionError):
            with self.assertRaisesRegex(ManifestError, 'not valid YAML: input is too deeply nested'):
                load_registry(ROOT / 'planning/views.yaml')

    def test_setting_depth_limit_on_both_inputs(self):
        for side in ('registry', 'inventory'):
            with self.subTest(side=side):
                registry = copy.deepcopy(self.registry)
                inventory = self.inventory()
                view = (registry if side == 'registry' else inventory)['views'][0]
                value = None
                for _ in range(128):
                    value = [value]
                view['filter'] = value
                self.assertEqual(compare_views(registry, inventory)['status'], 'drift')
                view['filter'] = {'nested': value}
                with self.assertRaisesRegex(ValueError, 'too deeply nested'):
                    compare_views(registry, inventory)

    def test_cli_rejects_excessive_filter_depth(self):
        with tempfile.TemporaryDirectory() as directory:
            capture = Path(directory) / 'capture.json'
            inventory = self.inventory()
            inventory['views'][0]['filter'] = 'NESTED'
            nested = '[' * 3000 + 'null' + ']' * 3000
            capture.write_text(json.dumps(inventory).replace('"NESTED"', nested))
            result = subprocess.run(
                [sys.executable, '-B', str(ROOT / 'scripts/planning_view_drift.py'),
                 str(ROOT / 'planning/views.yaml'), str(capture)],
                text=True, capture_output=True)
            self.assertEqual(result.returncode, 2)
            self.assertEqual(result.stdout, '')
            self.assertIn('too deeply nested', result.stderr)
            self.assertNotIn('Traceback', result.stderr)

    def test_cli_rejects_yaml_date_even_for_missing_view(self):
        with tempfile.TemporaryDirectory() as directory:
            registry = Path(directory) / 'registry.yaml'
            capture = Path(directory) / 'capture.json'
            registry.write_text('views:\n  - name: A\n    filter: 2026-01-01\n')
            for views in ([], [{'name': 'A', 'filter': '2026-01-01'}]):
                with self.subTest(views=views):
                    capture.write_text(json.dumps({'complete': True, 'views': views}))
                    result = subprocess.run(
                        [sys.executable, '-B', str(ROOT / 'scripts/planning_view_drift.py'),
                         str(registry), str(capture)], text=True, capture_output=True)
                    self.assertEqual(result.returncode, 2)
                    self.assertEqual(result.stdout, '')

    def test_cli_surrogate_drift_has_json_report(self):
        with tempfile.TemporaryDirectory() as directory:
            capture = Path(directory) / 'capture.json'
            inventory = self.inventory()
            inventory['views'][0]['filter'] = '\ud800'
            capture.write_text(json.dumps(inventory))
            result = subprocess.run(
                [sys.executable, '-B', str(ROOT / 'scripts/planning_view_drift.py'),
                 str(ROOT / 'planning/views.yaml'), str(capture)],
                text=True, encoding='utf-8', capture_output=True)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(json.loads(result.stdout)['divergent_settings'][0]['observed'], '\ud800')


if __name__ == '__main__':
    unittest.main()
