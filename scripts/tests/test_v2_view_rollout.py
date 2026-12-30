import copy
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))

from planning_view_drift import OBSERVABLE_FIELDS, compare_views, load_registry  # noqa: E402

GROUP_253 = (
    'Decomposition QA',
    'Taxonomy Audit',
    'Agent Groups',
    'Risk & Compliance',
)
GROUP_254 = (
    'Cross-Area Handoffs',
    'Ownerless Work',
    'Evaluation Gate',
)
ROADMAP_VIEW = 'Roadmap'
CUSTOM_VIEW_NAME = 'Synthetic Custom Triage'


def _project_view(entry: dict, synthetic_id: str, number: int, owner: str) -> dict:
    view = {
        'name': entry['name'],
        'id': synthetic_id,
        'number': number,
        'owner': owner,
    }
    for field in OBSERVABLE_FIELDS:
        if field in entry:
            view[field] = copy.deepcopy(entry[field])
    return view


def _can_plan_additive_group(report: dict) -> bool:
    """Only allow simulated additive creation when the capture is unambiguous and aligned."""
    return (
        report['status'] == 'drift'
        and not report['ambiguous_names']
        and not report['unobserved_fields']
        and not report['divergent_settings']
    )


def _simulate_add_missing_group(
    registry_by_name: dict[str, dict],
    inventory: dict,
    group_names: tuple[str, ...],
    next_number_start: int,
) -> tuple[dict, list[str], dict]:
    """Return (updated_inventory, added_names, report) without mutating inputs."""
    registry = {'views': list(registry_by_name.values())}
    report = compare_views(registry, inventory)
    updated = copy.deepcopy(inventory)
    if not _can_plan_additive_group(report):
        return updated, [], report

    allowed = set(group_names)
    to_add = [name for name in report['missing_views'] if name in allowed]
    added = []
    for offset, name in enumerate(to_add):
        if name == ROADMAP_VIEW:
            continue
        number = next_number_start + offset
        updated['views'].append(
            _project_view(
                registry_by_name[name],
                f'synthetic-added-{number}',
                number,
                'synthetic-rehearsal',
            )
        )
        added.append(name)
    return updated, added, report


class V2ViewRolloutRehearsalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.registry = load_registry(ROOT / 'planning/views.yaml')
        cls.by_name = {view['name']: view for view in cls.registry['views']}
        cls.v1_names = [
            view['name'] for view in cls.registry['views'] if view.get('stage') == 'V1'
        ]
        cls.v2_names = [
            view['name'] for view in cls.registry['views'] if view.get('stage') == 'V2'
        ]

    def base_capture(self) -> dict:
        """Build an independent synthetic capture with V1 views, a custom view, and partial V2."""
        views = []
        for idx, name in enumerate(self.v1_names, start=1):
            views.append(
                _project_view(self.by_name[name], f'synthetic-v1-{idx}', idx, 'synthetic-owner')
            )
        # Include an unrelated custom view that must survive untouched.
        views.append(
            {
                'name': CUSTOM_VIEW_NAME,
                'id': 'synthetic-custom-1',
                'number': 90,
                'owner': 'synthetic-custom-owner',
                'layout': 'board',
                'filter': 'label:"area:docs" is:open',
                'vertical_group_by': 'Status',
                'visible_fields': ['Title', 'Labels', 'Assignees'],
            }
        )
        # Partially install the first V2 group (#253) with one pre-existing view.
        views.append(
            _project_view(
                self.by_name['Decomposition QA'],
                'synthetic-v2-existing-1',
                91,
                'synthetic-existing-owner',
            )
        )
        return {'complete': True, 'views': views}

    def test_registry_groups_and_roadmap_separation(self):
        self.assertEqual(len(self.v1_names), 7)
        self.assertEqual(
            set(self.v2_names),
            set(GROUP_253) | set(GROUP_254) | {ROADMAP_VIEW},
        )
        roadmap = self.by_name[ROADMAP_VIEW]
        self.assertEqual(roadmap.get('stage'), 'V2')
        self.assertTrue(roadmap.get('requires_dates'))
        self.assertNotIn(ROADMAP_VIEW, GROUP_253)
        self.assertNotIn(ROADMAP_VIEW, GROUP_254)
        self.assertEqual(set(GROUP_253) & set(GROUP_254), set())

    def test_additive_rollout_in_both_orders_preserves_existing_and_is_idempotent(self):
        orders = (
            (
                ('#253', GROUP_253, ['Taxonomy Audit', 'Agent Groups', 'Risk & Compliance']),
                ('#254', GROUP_254, ['Cross-Area Handoffs', 'Ownerless Work', 'Evaluation Gate']),
            ),
            (
                ('#254', GROUP_254, ['Cross-Area Handoffs', 'Ownerless Work', 'Evaluation Gate']),
                ('#253', GROUP_253, ['Taxonomy Audit', 'Agent Groups', 'Risk & Compliance']),
            ),
        )
        initial_missing_expected = [
            'Taxonomy Audit',
            'Agent Groups',
            'Risk & Compliance',
            'Cross-Area Handoffs',
            'Ownerless Work',
            'Evaluation Gate',
            ROADMAP_VIEW,
        ]

        for order in orders:
            label = f"{order[0][0]} then {order[1][0]}"
            with self.subTest(order=label):
                capture = self.base_capture()
                initial_by_name = {view['name']: copy.deepcopy(view) for view in capture['views']}

                initial_report = compare_views(self.registry, capture)
                self.assertEqual(initial_report['status'], 'drift')
                self.assertEqual(initial_report['missing_views'], initial_missing_expected)
                self.assertEqual(initial_report['divergent_settings'], [])
                self.assertEqual(initial_report['ambiguous_names'], [])
                self.assertEqual(initial_report['unobserved_fields'], [])

                # Step 1: apply first group only.
                _, first_group, first_expected_added = order[0]
                after_first, added_first, _ = _simulate_add_missing_group(
                    self.by_name, capture, first_group, next_number_start=100
                )
                self.assertEqual(added_first, first_expected_added)

                first_by_name = {view['name']: view for view in after_first['views']}
                for name, original in initial_by_name.items():
                    self.assertEqual(first_by_name[name], original)

                after_first_report = compare_views(self.registry, after_first)
                self.assertEqual(after_first_report['status'], 'drift')
                self.assertEqual(
                    after_first_report['missing_views'],
                    [n for n in initial_missing_expected if n not in first_expected_added],
                )
                self.assertIn(ROADMAP_VIEW, after_first_report['missing_views'])

                # Step 2: apply second group only.
                _, second_group, second_expected_added = order[1]
                after_second, added_second, _ = _simulate_add_missing_group(
                    self.by_name, after_first, second_group, next_number_start=200
                )
                self.assertEqual(added_second, second_expected_added)

                second_by_name = {view['name']: view for view in after_second['views']}
                for name, prior in first_by_name.items():
                    self.assertEqual(second_by_name[name], prior)

                after_second_report = compare_views(self.registry, after_second)
                self.assertEqual(after_second_report['status'], 'drift')
                self.assertEqual(after_second_report['missing_views'], [ROADMAP_VIEW])
                self.assertEqual(after_second_report['divergent_settings'], [])
                self.assertEqual(after_second_report['ambiguous_names'], [])
                self.assertEqual(after_second_report['unobserved_fields'], [])

                # Step 3: repeating both groups adds nothing and mutates nothing.
                repeat_first, repeat_added_first, _ = _simulate_add_missing_group(
                    self.by_name, after_second, first_group, next_number_start=300
                )
                repeat_second, repeat_added_second, _ = _simulate_add_missing_group(
                    self.by_name, repeat_first, second_group, next_number_start=400
                )
                self.assertEqual(repeat_added_first, [])
                self.assertEqual(repeat_added_second, [])
                self.assertEqual(repeat_second, after_second)

    def test_divergent_existing_view_blocks_missing_list_authorization(self):
        capture = self.base_capture()
        capture['views'][0]['filter'] = 'is:closed'
        before = copy.deepcopy(capture)

        after, added, report = _simulate_add_missing_group(
            self.by_name, capture, GROUP_253, next_number_start=100
        )
        # Missing views are still reported, so missing_views alone would look actionable.
        self.assertEqual(report['status'], 'drift')
        self.assertTrue(report['missing_views'])
        self.assertTrue(report['divergent_settings'])
        self.assertEqual(report['divergent_settings'][0]['view'], self.v1_names[0])
        self.assertEqual(added, [])
        self.assertEqual(after, before)

    def test_duplicate_registry_name_blocks_missing_list_authorization(self):
        capture = self.base_capture()
        duplicate = copy.deepcopy(
            next(v for v in capture['views'] if v['name'] == 'Decomposition QA')
        )
        duplicate['id'] = 'synthetic-v2-duplicate'
        duplicate['number'] = 92
        capture['views'].append(duplicate)
        before = copy.deepcopy(capture)

        after, added, report = _simulate_add_missing_group(
            self.by_name, capture, GROUP_253, next_number_start=100
        )
        self.assertEqual(report['status'], 'unverified')
        self.assertEqual(report['ambiguous_names'], ['Decomposition QA'])
        self.assertEqual(report['missing_views'], [])
        self.assertEqual(added, [])
        self.assertEqual(after, before)

    def test_incomplete_discovery_blocks_missing_list_authorization(self):
        capture = self.base_capture()
        capture['complete'] = False
        before = copy.deepcopy(capture)

        after, added, report = _simulate_add_missing_group(
            self.by_name, capture, GROUP_254, next_number_start=100
        )
        self.assertEqual(report['status'], 'unverified')
        self.assertEqual(report['missing_views'], [])
        self.assertEqual(added, [])
        self.assertEqual(after, before)

    def test_unobserved_field_blocks_missing_list_authorization(self):
        capture = self.base_capture()
        del capture['views'][0]['sort_by']
        before = copy.deepcopy(capture)

        after, added, report = _simulate_add_missing_group(
            self.by_name, capture, GROUP_253, next_number_start=100
        )
        # Missing views remain populated when complete=True and no names are ambiguous.
        self.assertEqual(report['status'], 'unverified')
        self.assertTrue(report['missing_views'])
        self.assertEqual(
            report['unobserved_fields'],
            [{'view': self.v1_names[0], 'field': 'sort_by'}],
        )
        self.assertEqual(added, [])
        self.assertEqual(after, before)


if __name__ == '__main__':
    unittest.main()
