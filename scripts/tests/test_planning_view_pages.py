import copy
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))

from planning_view_drift import OBSERVABLE_FIELDS, load_registry  # noqa: E402
from planning_view_pages import collect_and_compare_views, collect_view_pages  # noqa: E402

PROJECT_ID = 'PVT_kwDOExample123'
OBSERVATION_ID = 'obs-2026-12-30T18:00:00Z'


def _make_reader(pages, seen_cursors=None):
    def reader(cursor):
        if seen_cursors is not None:
            seen_cursors.append(cursor)
        index = len(seen_cursors) - 1 if seen_cursors is not None else 0
        if seen_cursors is None:
            key = cursor
            if key not in pages:
                raise AssertionError(f'unexpected cursor: {key!r}')
            return copy.deepcopy(pages[key])
        if isinstance(pages, dict):
            if cursor not in pages:
                raise AssertionError(f'unexpected cursor: {cursor!r}')
            return copy.deepcopy(pages[cursor])
        if index >= len(pages):
            raise AssertionError(f'unexpected extra call at index {index}')
        return copy.deepcopy(pages[index])

    return reader


class PlanningViewPagesTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.registry = load_registry(ROOT / 'planning/views.yaml')

    def normalized_views(self):
        fields = ('name', *OBSERVABLE_FIELDS)
        return [
            {key: copy.deepcopy(view[key]) for key in fields if key in view}
            for view in self.registry['views']
        ]

    def paged(self, views, chunk_size=5, *, project_id=PROJECT_ID,
              observation_id=OBSERVATION_ID):
        pages = []
        for start in range(0, len(views), chunk_size):
            chunk = views[start:start + chunk_size]
            has_next = start + chunk_size < len(views)
            page_index = start // chunk_size + 1
            pages.append({
                'project_id': project_id,
                'observation_id': observation_id,
                'views': chunk,
                'has_next_page': has_next,
                'end_cursor': f'cursor-{page_index}' if has_next else None,
            })
        if not pages:
            pages.append({
                'project_id': project_id,
                'observation_id': observation_id,
                'views': [],
                'has_next_page': False,
                'end_cursor': None,
            })
        return pages

    def test_complete_multipage_collection_verifies_registry(self):
        views = self.normalized_views()
        pages = self.paged(views, chunk_size=5)
        seen = []
        result = collect_and_compare_views(
            self.registry,
            _make_reader(pages, seen),
            project_id=PROJECT_ID,
            observation_id=OBSERVATION_ID,
        )
        self.assertEqual(seen, [None, 'cursor-1', 'cursor-2'])
        self.assertEqual(result['status'], 'verified')
        self.assertTrue(result['complete'])
        self.assertIsNone(result['reason'])
        self.assertEqual(result['pages_read'], 3)
        self.assertEqual(result['view_count'], len(views))
        self.assertEqual(result['missing_views'], [])
        self.assertEqual(result['divergent_settings'], [])
        self.assertEqual(result['unobserved_fields'], [])
        self.assertEqual(result['ambiguous_names'], [])

    def test_final_page_difference_reports_drift(self):
        views = self.normalized_views()
        final_name = views[-1]['name']
        views[-1]['filter'] = 'is:closed'
        pages = self.paged(views, chunk_size=5)
        seen = []
        result = collect_and_compare_views(
            self.registry,
            _make_reader(pages, seen),
            project_id=PROJECT_ID,
            observation_id=OBSERVATION_ID,
        )
        self.assertEqual(seen, [None, 'cursor-1', 'cursor-2'])
        self.assertTrue(result['complete'])
        self.assertEqual(result['status'], 'drift')
        self.assertEqual(result['missing_views'], [])
        self.assertEqual(result['divergent_settings'], [{
            'view': final_name,
            'field': 'filter',
            'expected': 'is:open',
            'observed': 'is:closed',
        }])

    def test_missing_settings_report_unverified(self):
        views = self.normalized_views()
        target_name = views[0]['name']
        del views[0]['sort_by']
        pages = self.paged(views, chunk_size=6)
        result = collect_and_compare_views(
            self.registry,
            _make_reader(pages, []),
            project_id=PROJECT_ID,
            observation_id=OBSERVATION_ID,
        )
        self.assertTrue(result['complete'])
        self.assertEqual(result['status'], 'unverified')
        self.assertEqual(result['unobserved_fields'], [{
            'view': target_name,
            'field': 'sort_by',
        }])
        self.assertEqual(result['divergent_settings'], [])

    def test_explicit_null_preserved_as_drift_not_missing(self):
        views = self.normalized_views()
        target_name = views[0]['name']
        views[0]['sort_by'] = None
        pages = self.paged(views, chunk_size=6)
        result = collect_and_compare_views(
            self.registry,
            _make_reader(pages, []),
            project_id=PROJECT_ID,
            observation_id=OBSERVATION_ID,
        )
        self.assertTrue(result['complete'])
        self.assertEqual(result['status'], 'drift')
        self.assertEqual(result['unobserved_fields'], [])
        self.assertEqual(len(result['divergent_settings']), 1)
        self.assertEqual(result['divergent_settings'][0]['view'], target_name)
        self.assertEqual(result['divergent_settings'][0]['field'], 'sort_by')
        self.assertIsNone(result['divergent_settings'][0]['observed'])

    def test_setting_order_preserved(self):
        views = self.normalized_views()
        target = views[0]
        original_fields = list(target['visible_fields'])
        reordered = list(reversed(original_fields))
        target['visible_fields'] = reordered
        pages = self.paged(views, chunk_size=6)

        inventory = collect_view_pages(
            _make_reader(pages, []),
            project_id=PROJECT_ID,
            observation_id=OBSERVATION_ID,
        )
        self.assertTrue(inventory['complete'])
        self.assertEqual(inventory['views'][0]['visible_fields'], reordered)
        self.assertEqual(list(inventory['views'][0].keys()), list(target.keys()))

        result = collect_and_compare_views(
            self.registry,
            _make_reader(pages, []),
            project_id=PROJECT_ID,
            observation_id=OBSERVATION_ID,
        )
        self.assertEqual(result['status'], 'drift')
        self.assertEqual(result['divergent_settings'][0]['observed'], reordered)

    def test_duplicate_names_across_pages_report_unverified(self):
        views = self.normalized_views()
        duplicate = copy.deepcopy(views[0])
        views.append(duplicate)
        pages = self.paged(views, chunk_size=5)
        result = collect_and_compare_views(
            self.registry,
            _make_reader(pages, []),
            project_id=PROJECT_ID,
            observation_id=OBSERVATION_ID,
        )
        self.assertTrue(result['complete'])
        self.assertEqual(result['status'], 'unverified')
        self.assertEqual(result['ambiguous_names'], [duplicate['name']])
        self.assertEqual(result['missing_views'], [])

    def test_cursor_loop_stops_and_never_calls_compare_views(self):
        views = self.normalized_views()
        cases = (
            ('self-loop', [
                {'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID,
                 'views': views[:3], 'has_next_page': True, 'end_cursor': 'c1'},
                {'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID,
                 'views': views[3:6], 'has_next_page': True, 'end_cursor': 'c1'},
            ]),
            ('two-step-cycle', [
                {'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID,
                 'views': views[:3], 'has_next_page': True, 'end_cursor': 'c1'},
                {'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID,
                 'views': views[3:6], 'has_next_page': True, 'end_cursor': 'c2'},
                {'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID,
                 'views': views[6:9], 'has_next_page': True, 'end_cursor': 'c1'},
            ]),
        )
        for label, pages in cases:
            with self.subTest(case=label):
                seen = []
                with patch('planning_view_pages.compare_views') as spy:
                    result = collect_and_compare_views(
                        self.registry,
                        _make_reader(pages, seen),
                        project_id=PROJECT_ID,
                        observation_id=OBSERVATION_ID,
                    )
                spy.assert_not_called()
                self.assertFalse(result['complete'])
                self.assertEqual(result['status'], 'unverified')
                self.assertEqual(result['reason'], 'cursor_loop')
                self.assertEqual(len(seen), len(pages))

    def test_foreign_project_rejected_without_calling_compare_views(self):
        views = self.normalized_views()
        pages = self.paged(views, chunk_size=5)
        pages[1]['project_id'] = 'PVT_FOREIGN_999'
        seen = []
        with patch('planning_view_pages.compare_views') as spy:
            inventory = collect_view_pages(
                _make_reader(pages, seen),
                project_id=PROJECT_ID,
                observation_id=OBSERVATION_ID,
            )
            result = collect_and_compare_views(
                self.registry,
                _make_reader(pages, []),
                project_id=PROJECT_ID,
                observation_id=OBSERVATION_ID,
            )
        spy.assert_not_called()
        self.assertEqual(seen, [None, 'cursor-1'])
        self.assertFalse(inventory['complete'])
        self.assertEqual(inventory['reason'], 'project_mismatch')
        self.assertEqual(len(inventory['views']), 5)
        self.assertFalse(result['complete'])
        self.assertEqual(result['status'], 'unverified')
        self.assertEqual(result['reason'], 'project_mismatch')

    def test_observation_mismatch_rejected(self):
        views = self.normalized_views()
        pages = self.paged(views, chunk_size=5)
        pages[1]['observation_id'] = 'obs-other'
        with patch('planning_view_pages.compare_views') as spy:
            result = collect_and_compare_views(
                self.registry,
                _make_reader(pages, []),
                project_id=PROJECT_ID,
                observation_id=OBSERVATION_ID,
            )
        spy.assert_not_called()
        self.assertFalse(result['complete'])
        self.assertEqual(result['status'], 'unverified')
        self.assertEqual(result['reason'], 'observation_mismatch')

    def test_start_cursor_mismatch_rejected(self):
        views = self.normalized_views()
        pages = self.paged(views, chunk_size=5)
        pages[0]['start_cursor'] = None
        pages[1]['start_cursor'] = 'wrong-cursor'
        with patch('planning_view_pages.compare_views') as spy:
            result = collect_and_compare_views(
                self.registry,
                _make_reader(pages, []),
                project_id=PROJECT_ID,
                observation_id=OBSERVATION_ID,
            )
        spy.assert_not_called()
        self.assertFalse(result['complete'])
        self.assertEqual(result['status'], 'unverified')
        self.assertEqual(result['reason'], 'cursor_mismatch')

    def test_invalid_end_cursor_and_has_next_page_rejected(self):
        views = self.normalized_views()
        bad_pages = (
            {'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID,
             'views': views[:2], 'has_next_page': True, 'end_cursor': None},
            {'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID,
             'views': views[:2], 'has_next_page': True, 'end_cursor': ''},
            {'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID,
             'views': views[:2], 'has_next_page': True, 'end_cursor': '   '},
            {'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID,
             'views': views[:2], 'has_next_page': True, 'end_cursor': 123},
            {'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID,
             'views': views[:2], 'has_next_page': 1, 'end_cursor': None},
            {'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID,
             'views': views[:2], 'has_next_page': False, 'end_cursor': 42},
        )
        for page in bad_pages:
            with self.subTest(page=page):
                with patch('planning_view_pages.compare_views') as spy:
                    result = collect_and_compare_views(
                        self.registry,
                        _make_reader([page], []),
                        project_id=PROJECT_ID,
                        observation_id=OBSERVATION_ID,
                    )
                spy.assert_not_called()
                self.assertFalse(result['complete'])
                self.assertEqual(result['status'], 'unverified')
                self.assertEqual(result['reason'], 'invalid_page_info')

    def test_page_limit_enforced(self):
        views = self.normalized_views()
        pages = self.paged(views, chunk_size=5)
        seen = []
        with patch('planning_view_pages.compare_views') as spy:
            result = collect_and_compare_views(
                self.registry,
                _make_reader(pages, seen),
                project_id=PROJECT_ID,
                observation_id=OBSERVATION_ID,
                max_pages=2,
            )
        spy.assert_not_called()
        self.assertEqual(seen, [None, 'cursor-1'])
        self.assertFalse(result['complete'])
        self.assertEqual(result['status'], 'unverified')
        self.assertEqual(result['reason'], 'page_limit_exceeded')
        self.assertEqual(result['pages_read'], 2)

    def test_item_limit_enforced(self):
        views = self.normalized_views()
        pages = self.paged(views, chunk_size=5)
        with patch('planning_view_pages.compare_views') as spy:
            result = collect_and_compare_views(
                self.registry,
                _make_reader(pages, []),
                project_id=PROJECT_ID,
                observation_id=OBSERVATION_ID,
                max_views=8,
            )
        spy.assert_not_called()
        self.assertFalse(result['complete'])
        self.assertEqual(result['status'], 'unverified')
        self.assertEqual(result['reason'], 'item_limit_exceeded')
        self.assertEqual(result['view_count'], 5)

    def test_reader_exception_returns_unverified_without_leaking_message(self):
        views = self.normalized_views()
        pages = self.paged(views, chunk_size=5)

        def flaky_reader(cursor):
            if cursor is None:
                return copy.deepcopy(pages[0])
            raise RuntimeError('sensitive-token-value')

        with patch('planning_view_pages.compare_views') as spy:
            result = collect_and_compare_views(
                self.registry,
                flaky_reader,
                project_id=PROJECT_ID,
                observation_id=OBSERVATION_ID,
            )
        spy.assert_not_called()
        self.assertFalse(result['complete'])
        self.assertEqual(result['status'], 'unverified')
        self.assertEqual(result['reason'], 'reader_error')
        self.assertNotIn('sensitive-token-value', repr(result))

    def test_invalid_page_and_view_shapes_fail_closed(self):
        cases = (
            ('non_dict_page', ['not-a-dict'], 'invalid_page'),
            ('non_list_views', [{
                'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID,
                'views': 'bad', 'has_next_page': False, 'end_cursor': None,
            }], 'invalid_page'),
            ('non_dict_view', [{
                'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID,
                'views': ['bad'], 'has_next_page': False, 'end_cursor': None,
            }], 'invalid_view'),
            ('empty_view_name', [{
                'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID,
                'views': [{'name': '   '}], 'has_next_page': False, 'end_cursor': None,
            }], 'invalid_view'),
            ('nonfinite_setting', [{
                'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID,
                'views': [{'name': 'Program & Hierarchy', 'filter': float('nan')}],
                'has_next_page': False, 'end_cursor': None,
            }], 'invalid_view_setting'),
        )
        for label, pages, reason in cases:
            with self.subTest(case=label):
                with patch('planning_view_pages.compare_views') as spy:
                    result = collect_and_compare_views(
                        self.registry,
                        _make_reader(pages, []),
                        project_id=PROJECT_ID,
                        observation_id=OBSERVATION_ID,
                    )
                spy.assert_not_called()
                self.assertFalse(result['complete'])
                self.assertEqual(result['status'], 'unverified')
                self.assertEqual(result['reason'], reason)

    def test_invalid_caller_arguments_raise_value_error(self):
        reader = _make_reader([], [])
        for kwargs in (
            {'reader': 'not-callable', 'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID},
            {'reader': reader, 'project_id': '', 'observation_id': OBSERVATION_ID},
            {'reader': reader, 'project_id': PROJECT_ID, 'observation_id': '   '},
            {'reader': reader, 'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID, 'max_pages': 0},
            {'reader': reader, 'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID, 'max_pages': True},
            {'reader': reader, 'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID, 'max_views': 0},
            {'reader': reader, 'project_id': PROJECT_ID, 'observation_id': OBSERVATION_ID, 'max_views': False},
        ):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                collect_view_pages(**kwargs)

    def test_assembled_inventory_is_deep_copied(self):
        views = self.normalized_views()
        page = {
            'project_id': PROJECT_ID,
            'observation_id': OBSERVATION_ID,
            'views': views,
            'has_next_page': False,
            'end_cursor': None,
        }
        inventory = collect_view_pages(
            lambda cursor: page,
            project_id=PROJECT_ID,
            observation_id=OBSERVATION_ID,
        )
        page['views'][0]['visible_fields'].append('Mutated')
        self.assertNotIn('Mutated', inventory['views'][0]['visible_fields'])

    def test_extra_views_on_pages_do_not_block_verification(self):
        views = self.normalized_views()
        views.append({'name': 'Custom Team View', 'layout': 'board'})
        pages = self.paged(views, chunk_size=5)
        result = collect_and_compare_views(
            self.registry,
            _make_reader(pages, []),
            project_id=PROJECT_ID,
            observation_id=OBSERVATION_ID,
        )
        self.assertEqual(result['status'], 'verified')
        self.assertTrue(result['complete'])


if __name__ == '__main__':
    unittest.main()
