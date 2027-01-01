"""Test recovery when a narrow paginated view repair has an uncertain outcome.

Exercises ``repair_paged_view_setting`` offline with a stateful multi-page
local reader and an apply callback that can mutate then raise, raise before
mutating, or succeed before a readback page becomes unavailable.
"""

import copy
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))

from planning_view_drift import load_registry  # noqa: E402
from reconciler_paged_view_repair import PagedViewRepairPorts, repair_paged_view_setting  # noqa: E402
from reconciler_view_repair import RepairAuthorization  # noqa: E402


class ViewRepairUncertainReplayTests(unittest.TestCase):
    PROJECT = 'PVT_ctr_planning_001'
    BASE_TIME = 1_700_000_100
    PRIOR = 'is:open label:"wrong"'
    THIRD_VALUE = 'is:open label:"external-override"'

    @classmethod
    def setUpClass(cls):
        cls.registry = load_registry(ROOT / 'planning/views.yaml')
        cls.target_index = max(1, len(cls.registry['views']) // 2)
        cls.target_view = cls.registry['views'][cls.target_index]
        cls.target_name = cls.target_view['name']
        cls.expected_value = copy.deepcopy(cls.target_view['filter'])
        assert len(cls.registry['views']) >= 3, 'need at least 3 views for multi-page boundaries'

    def setUp(self):
        self.views = [
            {
                key: copy.deepcopy(value)
                for key, value in view.items()
                if key in ('name', 'layout', 'filter', 'group_by', 'vertical_group_by', 'sort_by', 'visible_fields')
            }
            for view in self.registry['views']
        ]
        # Attach unmanaged settings on views across all page boundaries.
        self.views[0]['owner_bookmark'] = 'keep-page-1'
        target = self._get_view(self.target_name)
        target['filter'] = self.PRIOR
        target['private_note'] = 'keep-target-unmanaged'
        self.views[-1]['display_density'] = 'compact-final-page'

        self.initial_views = copy.deepcopy(self.views)
        self.reads = []
        self.writes = []
        self.applied_mutations = 0
        self.apply_mode = 'succeed'
        self.unavailable_read = None
        self.reverse_on_observation = None

    def _get_view(self, name):
        return next(v for v in self.views if v['name'] == name)

    def _authorization(self, *, auth_id='auth-1', observed_at=None, max_age=120):
        return RepairAuthorization(
            authorization_id=auth_id,
            authorized_by='owner',
            project_id=self.PROJECT,
            view_name=self.target_name,
            field='filter',
            expected_value=copy.deepcopy(self.expected_value),
            prior_observed_value=self.PRIOR,
            observed_at=self.BASE_TIME - 20 if observed_at is None else observed_at,
            max_age_seconds=max_age,
        )

    def _run(
        self,
        *,
        auth_id='auth-1',
        pre_id='pre-1',
        pre_at=None,
        post_id='post-1',
        post_at=None,
        now=None,
        auth_observed_at=None,
    ):
        call_now = self.BASE_TIME if now is None else now
        pre_observed_at = call_now - 10 if pre_at is None else pre_at
        post_observed_at = call_now - 5 if post_at is None else post_at

        def read_page(observation_id, cursor):
            self.reads.append((observation_id, cursor))
            if self.unavailable_read == (observation_id, cursor):
                raise RuntimeError(f'page unavailable for {observation_id} cursor={cursor}')

            ordered = copy.deepcopy(self.views)
            if self.reverse_on_observation == observation_id:
                ordered.reverse()

            first_split = max(1, len(ordered) // 3)
            second_split = max(first_split + 1, (2 * len(ordered)) // 3)
            if cursor is None:
                batch, has_next, end_cursor = ordered[:first_split], True, 'p2'
            elif cursor == 'p2':
                batch, has_next, end_cursor = ordered[first_split:second_split], True, 'p3'
            elif cursor == 'p3':
                batch, has_next, end_cursor = ordered[second_split:], False, None
            else:
                raise AssertionError(f'unexpected cursor: {cursor}')

            return {
                'project_id': self.PROJECT,
                'observation_id': observation_id,
                'start_cursor': cursor,
                'views': batch,
                'has_next_page': has_next,
                'end_cursor': end_cursor,
            }

        def apply_setting(project, name, field, prior, value):
            self.writes.append((project, name, field, prior, value))
            target = self._get_view(name)
            self.assertEqual(target[field], prior)
            if self.apply_mode == 'raise_before_mutate':
                raise RuntimeError('apply failed before mutation')
            target[field] = copy.deepcopy(value)
            self.applied_mutations += 1
            if self.apply_mode == 'mutate_then_raise':
                raise RuntimeError('apply response lost after mutation')

        auth = self._authorization(auth_id=auth_id, observed_at=auth_observed_at)
        return repair_paged_view_setting(
            self.registry,
            self.PROJECT,
            auth,
            PagedViewRepairPorts(read_page, apply_setting),
            pre_observation_id=pre_id,
            pre_observed_at=pre_observed_at,
            readback_observation_id=post_id,
            readback_observed_at=post_observed_at,
            now=call_now,
        )

    def _assert_unrelated_and_unmanaged_preserved(self, expected_target_filter):
        for initial in self.initial_views:
            current = self._get_view(initial['name'])
            if initial['name'] == self.target_name:
                expected = copy.deepcopy(initial)
                expected['filter'] = copy.deepcopy(expected_target_filter)
                self.assertEqual(current, expected)
            else:
                self.assertEqual(current, initial)

    def test_mutate_then_raise_replay_is_already_aligned_without_receipt(self):
        self.apply_mode = 'mutate_then_raise'
        first = self._run(auth_id='auth-1', pre_id='pre-1', post_id='post-1')
        self.assertEqual(first['status'], 'failed_apply')
        self.assertFalse(first['applied'])
        self.assertEqual(first['reason'], 'apply_error')
        self.assertIsNone(first['receipt'])
        self.assertEqual(len(self.writes), 1)
        self.assertEqual(self.applied_mutations, 1)
        self._assert_unrelated_and_unmanaged_preserved(self.expected_value)

        # Fresh complete observations after uncertain outcome see converged state.
        self.apply_mode = 'succeed'
        second = self._run(
            auth_id='auth-2',
            pre_id='pre-2',
            post_id='post-2',
            now=self.BASE_TIME + 10,
            auth_observed_at=self.BASE_TIME - 10,
        )
        self.assertEqual(second['status'], 'already_aligned')
        self.assertFalse(second['applied'])
        self.assertEqual(second['reason'], 'already_matches_registry')
        self.assertIsNone(second['receipt'])
        self.assertEqual(len(self.writes), 1)
        self.assertEqual(self.applied_mutations, 1)
        self._assert_unrelated_and_unmanaged_preserved(self.expected_value)

    def test_raise_before_mutate_replay_verifies_single_authorized_repair(self):
        self.apply_mode = 'raise_before_mutate'
        first = self._run(auth_id='auth-1', pre_id='pre-1', post_id='post-1')
        self.assertEqual(first['status'], 'failed_apply')
        self.assertFalse(first['applied'])
        self.assertEqual(first['reason'], 'apply_error')
        self.assertIsNone(first['receipt'])
        self.assertEqual(len(self.writes), 1)
        self.assertEqual(self.applied_mutations, 0)
        self._assert_unrelated_and_unmanaged_preserved(self.PRIOR)

        # Prior value remains; replay with fresh observations verifies one repair.
        self.apply_mode = 'succeed'
        replay_now = self.BASE_TIME + 10
        second = self._run(
            auth_id='auth-2',
            pre_id='pre-2',
            pre_at=replay_now - 8,
            post_id='post-2',
            post_at=replay_now - 3,
            now=replay_now,
            auth_observed_at=replay_now - 15,
        )
        self.assertEqual(second['status'], 'verified')
        self.assertTrue(second['applied'])
        self.assertEqual(len(self.writes), 2)
        self.assertEqual(self.applied_mutations, 1)
        receipt = second['receipt']
        self.assertIsNotNone(receipt)
        self.assertEqual(receipt['authorization_id'], 'auth-2')
        self.assertEqual(receipt['previous_value'], self.PRIOR)
        self.assertEqual(receipt['new_value'], self.expected_value)
        self.assertEqual(receipt['pre_observed_at'], replay_now - 8)
        self.assertEqual(receipt['post_observed_at'], replay_now - 3)
        self.assertEqual(receipt['verified_at'], replay_now)
        self.assertTrue(receipt['preserved_other_views'])
        self.assertTrue(receipt['preserved_unmanaged_settings'])
        self._assert_unrelated_and_unmanaged_preserved(self.expected_value)

    def test_succeed_with_later_readback_page_unavailable_replay_is_already_aligned(self):
        self.apply_mode = 'succeed'
        self.unavailable_read = ('post-1', 'p2')
        first = self._run(auth_id='auth-1', pre_id='pre-1', post_id='post-1')
        self.assertEqual(first['status'], 'failed_confirmation')
        self.assertTrue(first['applied'])
        self.assertEqual(first['reason'], 'readback_incomplete')
        self.assertIsNone(first['receipt'])
        self.assertEqual(len(self.writes), 1)
        self.assertEqual(self.applied_mutations, 1)
        self._assert_unrelated_and_unmanaged_preserved(self.expected_value)

        # Readback is healthy on next invocation; convergence does not fabricate attribution.
        self.unavailable_read = None
        second = self._run(
            auth_id='auth-2',
            pre_id='pre-2',
            post_id='post-2',
            now=self.BASE_TIME + 10,
            auth_observed_at=self.BASE_TIME - 10,
        )
        self.assertEqual(second['status'], 'already_aligned')
        self.assertFalse(second['applied'])
        self.assertEqual(second['reason'], 'already_matches_registry')
        self.assertIsNone(second['receipt'])
        self.assertEqual(len(self.writes), 1)
        self.assertEqual(self.applied_mutations, 1)
        self._assert_unrelated_and_unmanaged_preserved(self.expected_value)

    def test_succeed_with_first_readback_page_unavailable_replay_is_already_aligned(self):
        self.apply_mode = 'succeed'
        self.unavailable_read = ('post-1', None)
        first = self._run(auth_id='auth-1', pre_id='pre-1', post_id='post-1')
        self.assertEqual(first['status'], 'failed_confirmation')
        self.assertTrue(first['applied'])
        self.assertEqual(first['reason'], 'readback_incomplete')
        self.assertIsNone(first['receipt'])
        self.assertEqual(len(self.writes), 1)

        self.unavailable_read = None
        second = self._run(
            auth_id='auth-2',
            pre_id='pre-2',
            post_id='post-2',
            now=self.BASE_TIME + 10,
            auth_observed_at=self.BASE_TIME - 10,
        )
        self.assertEqual(second['status'], 'already_aligned')
        self.assertFalse(second['applied'])
        self.assertIsNone(second['receipt'])
        self.assertEqual(len(self.writes), 1)
        self._assert_unrelated_and_unmanaged_preserved(self.expected_value)

    def test_readback_unavailable_then_prior_value_remains_verifies_new_repair(self):
        self.apply_mode = 'succeed'
        self.unavailable_read = ('post-1', 'p3')
        first = self._run(auth_id='auth-1', pre_id='pre-1', post_id='post-1')
        self.assertEqual(first['status'], 'failed_confirmation')
        self.assertTrue(first['applied'])
        self.assertEqual(first['reason'], 'readback_incomplete')
        self.assertIsNone(first['receipt'])
        self.assertEqual(len(self.writes), 1)

        # Simulate prior value still present when fresh observations are captured.
        self._get_view(self.target_name)['filter'] = self.PRIOR
        self.unavailable_read = None
        second = self._run(
            auth_id='auth-2',
            pre_id='pre-2',
            post_id='post-2',
            now=self.BASE_TIME + 10,
            auth_observed_at=self.BASE_TIME - 10,
        )
        self.assertEqual(second['status'], 'verified')
        self.assertTrue(second['applied'])
        self.assertEqual(len(self.writes), 2)
        self.assertEqual(second['receipt']['authorization_id'], 'auth-2')
        self.assertEqual(second['receipt']['previous_value'], self.PRIOR)
        self.assertEqual(second['receipt']['new_value'], self.expected_value)
        self._assert_unrelated_and_unmanaged_preserved(self.expected_value)

    def test_third_value_after_mutate_then_raise_denies_old_authorization(self):
        self.apply_mode = 'mutate_then_raise'
        first = self._run(auth_id='auth-1', pre_id='pre-1', post_id='post-1')
        self.assertEqual(first['status'], 'failed_apply')
        self.assertIsNone(first['receipt'])
        self.assertEqual(len(self.writes), 1)

        # External actor updates target to a third value before replay.
        self._get_view(self.target_name)['filter'] = self.THIRD_VALUE
        self.apply_mode = 'succeed'
        second = self._run(
            auth_id='auth-1',
            pre_id='pre-2',
            post_id='post-2',
            now=self.BASE_TIME + 10,
            auth_observed_at=self.BASE_TIME - 10,
        )
        self.assertEqual(second['status'], 'denied')
        self.assertFalse(second['applied'])
        self.assertEqual(second['reason'], 'drift_since_authorization')
        self.assertIsNone(second['receipt'])
        self.assertEqual(len(self.writes), 1)
        self._assert_unrelated_and_unmanaged_preserved(self.THIRD_VALUE)

    def test_third_value_after_raise_before_mutate_denies_old_authorization(self):
        self.apply_mode = 'raise_before_mutate'
        first = self._run(auth_id='auth-1', pre_id='pre-1', post_id='post-1')
        self.assertEqual(first['status'], 'failed_apply')
        self.assertIsNone(first['receipt'])
        self.assertEqual(len(self.writes), 1)

        self._get_view(self.target_name)['filter'] = self.THIRD_VALUE
        self.apply_mode = 'succeed'
        second = self._run(
            auth_id='auth-1',
            pre_id='pre-2',
            post_id='post-2',
            now=self.BASE_TIME + 10,
            auth_observed_at=self.BASE_TIME - 10,
        )
        self.assertEqual(second['status'], 'denied')
        self.assertFalse(second['applied'])
        self.assertEqual(second['reason'], 'drift_since_authorization')
        self.assertIsNone(second['receipt'])
        self.assertEqual(len(self.writes), 1)
        self._assert_unrelated_and_unmanaged_preserved(self.THIRD_VALUE)

    def test_third_value_after_readback_unavailable_denies_old_authorization(self):
        self.apply_mode = 'succeed'
        self.unavailable_read = ('post-1', 'p2')
        first = self._run(auth_id='auth-1', pre_id='pre-1', post_id='post-1')
        self.assertEqual(first['status'], 'failed_confirmation')
        self.assertTrue(first['applied'])
        self.assertIsNone(first['receipt'])
        self.assertEqual(len(self.writes), 1)

        self._get_view(self.target_name)['filter'] = self.THIRD_VALUE
        self.unavailable_read = None
        second = self._run(
            auth_id='auth-1',
            pre_id='pre-2',
            post_id='post-2',
            now=self.BASE_TIME + 10,
            auth_observed_at=self.BASE_TIME - 10,
        )
        self.assertEqual(second['status'], 'denied')
        self.assertFalse(second['applied'])
        self.assertEqual(second['reason'], 'drift_since_authorization')
        self.assertIsNone(second['receipt'])
        self.assertEqual(len(self.writes), 1)
        self._assert_unrelated_and_unmanaged_preserved(self.THIRD_VALUE)

    def test_stale_pre_observation_on_replay_is_denied_without_write(self):
        self.apply_mode = 'raise_before_mutate'
        first = self._run(auth_id='auth-1', pre_id='pre-1', post_id='post-1')
        self.assertEqual(first['status'], 'failed_apply')
        self.assertEqual(len(self.writes), 1)

        self.apply_mode = 'succeed'
        second = self._run(
            auth_id='auth-2',
            pre_id='pre-2',
            pre_at=self.BASE_TIME - 500,
            post_id='post-2',
            now=self.BASE_TIME + 10,
            auth_observed_at=self.BASE_TIME - 10,
        )
        self.assertEqual(second['status'], 'denied')
        self.assertFalse(second['applied'])
        self.assertEqual(second['reason'], 'stale_inventory')
        self.assertIsNone(second['receipt'])
        self.assertEqual(len(self.writes), 1)
        self._assert_unrelated_and_unmanaged_preserved(self.PRIOR)

    def test_reordered_readback_pages_preserve_all_other_views_and_unmanaged_settings(self):
        self.apply_mode = 'raise_before_mutate'
        first = self._run(auth_id='auth-1', pre_id='pre-1', post_id='post-1')
        self.assertEqual(first['status'], 'failed_apply')
        self.assertEqual(self.applied_mutations, 0)

        self.apply_mode = 'succeed'
        self.reverse_on_observation = 'post-2'
        second = self._run(
            auth_id='auth-2',
            pre_id='pre-2',
            post_id='post-2',
            now=self.BASE_TIME + 10,
            auth_observed_at=self.BASE_TIME - 10,
        )
        self.assertEqual(second['status'], 'verified')
        self.assertTrue(second['applied'])
        self.assertEqual(self.applied_mutations, 1)
        self.assertTrue(second['receipt']['preserved_other_views'])
        self.assertTrue(second['receipt']['preserved_unmanaged_settings'])
        self._assert_unrelated_and_unmanaged_preserved(self.expected_value)


if __name__ == '__main__':
    unittest.main()
