import copy
import sys
import unittest
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))

from planning_view_drift import load_registry  # noqa: E402
from reconciler_paged_view_repair import PagedViewRepairPorts, repair_paged_view_setting  # noqa: E402
from reconciler_view_repair import RepairAuthorization  # noqa: E402


class PagedRepairTests(unittest.TestCase):
    PROJECT = 'PVT_ctr_planning_001'
    NOW = 1_700_000_100

    @classmethod
    def setUpClass(cls):
        cls.registry = load_registry(ROOT / 'planning/views.yaml')

    def setUp(self):
        self.views = [
            {key: copy.deepcopy(value) for key, value in view.items()
             if key in ('name', 'layout', 'filter', 'group_by', 'vertical_group_by', 'sort_by', 'visible_fields')}
            for view in self.registry['views']
        ]
        self.target = self.registry['views'][0]['name']
        self.prior = 'is:open label:"wrong"'
        next(view for view in self.views if view['name'] == self.target)['filter'] = self.prior
        next(view for view in self.views if view['name'] == self.target)['private_note'] = 'keep'
        self.reads = []
        self.writes = []
        self.mode = 'ok'

    def authorization(self):
        target = self.registry['views'][0]
        return RepairAuthorization(
            authorization_id='auth-1', authorized_by='owner', project_id=self.PROJECT,
            view_name=self.target, field='filter', expected_value=target['filter'],
            prior_observed_value=self.prior, observed_at=self.NOW - 20, max_age_seconds=100,
        )

    def run_repair(self, *, pre_at=None, post_at=None):
        def read_page(observation_id, cursor):
            self.reads.append((observation_id, cursor))
            if self.mode == 'partial' and observation_id == 'pre':
                bound_id = 'conflicting' if cursor else observation_id
            else:
                bound_id = observation_id
            ordered = copy.deepcopy(self.views)
            if observation_id == 'post' and self.mode == 'reorder':
                ordered.reverse()
            split = max(1, len(ordered) // 2)
            if cursor is None:
                batch, more, end = ordered[:split], True, 'next'
            else:
                batch, more, end = ordered[split:], False, None
            if self.mode == 'ambiguous' and observation_id == 'pre' and cursor:
                batch.append(copy.deepcopy(next(v for v in ordered if v['name'] == self.target)))
            return {'project_id': self.PROJECT, 'observation_id': bound_id,
                    'start_cursor': cursor, 'views': batch,
                    'has_next_page': more, 'end_cursor': end}

        def apply(project, name, field, prior, value):
            self.writes.append((project, name, field, prior, value))
            target = next(v for v in self.views if v['name'] == name)
            self.assertEqual(target[field], prior)
            target[field] = copy.deepcopy(value)
            if self.mode == 'concurrent':
                self.views[-1]['filter'] = 'concurrent unrelated edit'

        return repair_paged_view_setting(
            self.registry, self.PROJECT, self.authorization(),
            PagedViewRepairPorts(read_page, apply), pre_observation_id='pre',
            pre_observed_at=self.NOW - 10 if pre_at is None else pre_at,
            readback_observation_id='post',
            readback_observed_at=self.NOW - 9 if post_at is None else post_at,
            now=self.NOW,
        )

    def test_repairs_target_on_final_page_and_accepts_reordered_readback(self):
        self.mode = 'reorder'
        result = self.run_repair()
        self.assertEqual(result['status'], 'verified')
        self.assertEqual(len(self.writes), 1)
        self.assertEqual(result['receipt']['pre_observed_at'], self.NOW - 10)
        self.assertEqual(result['receipt']['post_observed_at'], self.NOW - 9)
        self.assertEqual(next(v for v in self.views if v['name'] == self.target)['private_note'], 'keep')

    def test_partial_or_conflicting_page_binding_performs_no_write(self):
        self.mode = 'partial'
        result = self.run_repair()
        self.assertEqual(result['status'], 'unresolved')
        self.assertEqual(result['reason'], 'incomplete_inventory')
        self.assertEqual(self.writes, [])

    def test_stale_pre_and_post_captures_do_not_verify(self):
        result = self.run_repair(pre_at=self.NOW - 500)
        self.assertEqual(result['status'], 'denied')
        self.assertEqual(self.writes, [])
        result = self.run_repair(post_at=self.NOW + 1)
        self.assertEqual(result['status'], 'denied')
        self.assertEqual(result['reason'], 'readback_stale')
        self.assertIsNone(result['receipt'])
        self.assertEqual(self.writes, [])

    def test_ambiguous_name_is_unresolved_without_write(self):
        self.mode = 'ambiguous'
        result = self.run_repair()
        self.assertEqual(result['status'], 'unresolved')
        self.assertEqual(result['reason'], 'ambiguous_view')
        self.assertEqual(self.writes, [])

    def test_concurrent_unrelated_edit_has_no_verified_receipt(self):
        self.mode = 'concurrent'
        result = self.run_repair()
        self.assertEqual(result['status'], 'failed_confirmation')
        self.assertEqual(result['reason'], 'unexpected_mutation')
        self.assertIsNone(result['receipt'])
        self.assertLessEqual(len(self.writes), 1)


if __name__ == '__main__':
    unittest.main()
