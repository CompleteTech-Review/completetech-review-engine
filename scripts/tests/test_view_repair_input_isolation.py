import copy
import sys
import unittest
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))

from reconciler_paged_view_repair import (  # noqa: E402
    PagedViewRepairPorts,
    repair_paged_view_setting,
)
from reconciler_view_repair import (  # noqa: E402
    RepairAuthorization,
    ViewRepairPorts,
    repair_view_setting,
)


def _nested_registry(sort_by: list[Any] | None = None, other_filter: str = 'is:open') -> dict[str, Any]:
    return {
        'views': [
            {
                'name': 'Backlog Board',
                'layout': 'board',
                'filter': 'is:open',
                'sort_by': copy.deepcopy(
                    [{'field': 'priority', 'direction': 'asc'}] if sort_by is None else sort_by
                ),
                'visible_fields': ['Status', 'Priority'],
                'metadata': {'owner': 'planning', 'note': object()},
            },
            {
                'name': 'Triage Queue',
                'layout': 'table',
                'filter': other_filter,
                'visible_fields': ['Status'],
            },
        ]
    }


def _nested_inventory(
    project_id: str,
    observed_at: int,
    *,
    sort_by: list[Any] | None = None,
    other_filter: str = 'is:open',
) -> dict[str, Any]:
    return {
        'project_id': project_id,
        'observed_at': observed_at,
        'complete': True,
        'views': [
            {
                'name': 'Backlog Board',
                'layout': 'board',
                'filter': 'is:open',
                'sort_by': copy.deepcopy(
                    [{'field': 'created_at', 'direction': 'desc'}] if sort_by is None else sort_by
                ),
                'visible_fields': ['Status', 'Priority'],
                'private_note': 'keep-me',
            },
            {
                'name': 'Triage Queue',
                'layout': 'table',
                'filter': other_filter,
                'visible_fields': ['Status'],
            },
        ],
    }


class ViewRepairInputIsolationTests(unittest.TestCase):
    PROJECT_ID = 'PVT_ctr_isolation_001'
    NOW = 1_700_000_200

    def _auth(
        self,
        expected_value: Any,
        prior_observed_value: Any,
        **overrides: Any,
    ) -> RepairAuthorization:
        params: dict[str, Any] = {
            'authorization_id': 'auth-iso-1',
            'authorized_by': 'owner@example.invalid',
            'project_id': self.PROJECT_ID,
            'view_name': 'Backlog Board',
            'field': 'sort_by',
            'expected_value': expected_value,
            'prior_observed_value': prior_observed_value,
            'observed_at': self.NOW - 20,
            'max_age_seconds': 300,
        }
        params.update(overrides)
        return RepairAuthorization(**params)

    def test_nested_setting_mutated_during_inventory_read_uses_original_snapshot(self):
        expected = [{'field': 'priority', 'direction': 'asc'}]
        prior = [{'field': 'created_at', 'direction': 'desc'}]
        registry = _nested_registry(sort_by=expected)
        auth = self._auth(expected_value=expected, prior_observed_value=prior)
        state = _nested_inventory(self.PROJECT_ID, self.NOW - 10, sort_by=prior)
        reads = 0
        apply_calls: list[dict[str, Any]] = []

        def read_inventory() -> dict[str, Any]:
            nonlocal reads
            reads += 1
            if reads == 1:
                # Mutate caller-owned nested dicts/lists in both registry and authorization.
                registry['views'][0]['sort_by'][0]['direction'] = 'desc'
                expected[0]['field'] = 'mutated'
                prior[0]['direction'] = 'asc'
                registry['views'][1]['filter'] = 'label:"registry-mutated"'
            return state

        def apply_setting(project_id, view_name, field, expected_prior, new_value) -> None:
            apply_calls.append(
                {
                    'project_id': project_id,
                    'view_name': view_name,
                    'field': field,
                    'expected_prior': copy.deepcopy(expected_prior),
                    'new_value': copy.deepcopy(new_value),
                }
            )
            state['views'][0][field] = copy.deepcopy(new_value)
            state['observed_at'] += 1

        result = repair_view_setting(
            registry,
            self.PROJECT_ID,
            auth,
            ViewRepairPorts(read_inventory=read_inventory, apply_setting=apply_setting),
            now=self.NOW,
        )

        self.assertEqual(result['status'], 'verified')
        self.assertEqual(len(apply_calls), 1)
        self.assertEqual(apply_calls[0]['expected_prior'], [{'field': 'created_at', 'direction': 'desc'}])
        self.assertEqual(apply_calls[0]['new_value'], [{'field': 'priority', 'direction': 'asc'}])
        self.assertEqual(result['receipt']['previous_value'], [{'field': 'created_at', 'direction': 'desc'}])
        self.assertEqual(result['receipt']['new_value'], [{'field': 'priority', 'direction': 'asc'}])

    def test_registry_and_authorization_mutated_during_apply_and_readback_still_verify_only_approved_change(self):
        expected = [{'field': 'priority', 'direction': 'asc'}]
        prior = [{'field': 'created_at', 'direction': 'desc'}]
        registry = _nested_registry(sort_by=expected)
        auth = self._auth(expected_value=expected, prior_observed_value=prior)
        state = _nested_inventory(self.PROJECT_ID, self.NOW - 10, sort_by=prior)
        reads = 0
        apply_calls: list[dict[str, Any]] = []

        def read_inventory() -> dict[str, Any]:
            nonlocal reads
            reads += 1
            if reads == 2:
                # Mutate registry and authorization during readback.
                registry['views'][0]['sort_by'][0]['field'] = 'changed-during-readback'
                expected[0]['direction'] = 'desc'
                object.__setattr__(auth, 'authorization_id', 'tampered-id')
                object.__setattr__(auth, 'authorized_by', 'tampered@example.invalid')
            return copy.deepcopy(state)

        def apply_setting(project_id, view_name, field, expected_prior, new_value) -> None:
            apply_calls.append(
                {
                    'expected_prior': copy.deepcopy(expected_prior),
                    'new_value': copy.deepcopy(new_value),
                }
            )
            # Apply the originally approved value to state.
            state['views'][0][field] = copy.deepcopy(new_value)
            state['observed_at'] += 1
            # Mutate the writer's own arguments in place.
            expected_prior[0]['field'] = 'writer-mutated-prior'
            new_value[0]['field'] = 'writer-mutated-new'
            # Mutate registry and authorization during apply.
            registry['views'][0]['sort_by'].append({'field': 'extra', 'direction': 'asc'})
            registry['views'][1]['filter'] = 'label:"mutated-other"'
            prior[0]['field'] = 'tampered-prior'
            expected[0]['field'] = 'tampered-expected'

        result = repair_view_setting(
            registry,
            self.PROJECT_ID,
            auth,
            ViewRepairPorts(read_inventory=read_inventory, apply_setting=apply_setting),
            now=self.NOW,
        )

        self.assertEqual(result['status'], 'verified')
        self.assertEqual(len(apply_calls), 1)
        self.assertEqual(result['receipt']['previous_value'], [{'field': 'created_at', 'direction': 'desc'}])
        self.assertEqual(result['receipt']['new_value'], [{'field': 'priority', 'direction': 'asc'}])
        self.assertEqual(result['receipt']['authorization_id'], 'auth-iso-1')
        self.assertEqual(result['receipt']['authorized_by'], 'owner@example.invalid')

    def test_mutated_registry_cannot_verify_divergent_apply_result(self):
        expected = [{'field': 'priority', 'direction': 'asc'}]
        prior = [{'field': 'created_at', 'direction': 'desc'}]
        registry = _nested_registry(sort_by=expected)
        auth = self._auth(expected_value=expected, prior_observed_value=prior)
        state = _nested_inventory(self.PROJECT_ID, self.NOW - 10, sort_by=prior)

        def apply_setting(_project_id, _view_name, field, _expected_prior, _new_value) -> None:
            hijacked = [{'field': 'hijacked', 'direction': 'desc'}]
            registry['views'][0][field] = copy.deepcopy(hijacked)
            state['views'][0][field] = copy.deepcopy(hijacked)
            state['observed_at'] += 1

        result = repair_view_setting(
            registry,
            self.PROJECT_ID,
            auth,
            ViewRepairPorts(read_inventory=lambda: copy.deepcopy(state), apply_setting=apply_setting),
            now=self.NOW,
        )

        self.assertEqual(result['status'], 'failed_confirmation')
        self.assertTrue(result['applied'])
        self.assertEqual(result['reason'], 'readback_mismatch')
        self.assertIsNone(result['receipt'])

    def test_unrelated_drift_during_apply_still_fails_confirmation(self):
        expected = [{'field': 'priority', 'direction': 'asc'}]
        prior = [{'field': 'created_at', 'direction': 'desc'}]
        registry = _nested_registry(sort_by=expected)
        auth = self._auth(expected_value=expected, prior_observed_value=prior)
        state = _nested_inventory(self.PROJECT_ID, self.NOW - 10, sort_by=prior)

        def apply_setting(_project_id, _view_name, field, _expected_prior, new_value) -> None:
            state['views'][0][field] = copy.deepcopy(new_value)
            state['views'][1]['filter'] = 'label:"unrelated-concurrent-change"'
            state['observed_at'] += 1
            # Even if the caller's registry is changed to match the unrelated drift,
            # confirmation must still compare against the pinned snapshots.
            registry['views'][1]['filter'] = 'label:"unrelated-concurrent-change"'

        result = repair_view_setting(
            registry,
            self.PROJECT_ID,
            auth,
            ViewRepairPorts(read_inventory=lambda: copy.deepcopy(state), apply_setting=apply_setting),
            now=self.NOW,
        )

        self.assertEqual(result['status'], 'failed_confirmation')
        self.assertTrue(result['applied'])
        self.assertEqual(result['reason'], 'unexpected_mutation')
        self.assertIsNone(result['receipt'])

    def test_paged_wrapper_isolates_registry_and_authorization_mutations(self):
        expected = [{'field': 'priority', 'direction': 'asc'}]
        prior = [{'field': 'created_at', 'direction': 'desc'}]
        registry = _nested_registry(sort_by=expected)
        auth = self._auth(expected_value=expected, prior_observed_value=prior)
        state = _nested_inventory(self.PROJECT_ID, self.NOW - 10, sort_by=prior)
        writes: list[dict[str, Any]] = []

        def read_page(observation_id: str, cursor: str | None) -> dict[str, Any]:
            if observation_id == 'pre' and cursor is None:
                registry['views'][0]['sort_by'][0]['field'] = 'mutated-on-pre-page-1'
                expected[0]['direction'] = 'desc'
            if observation_id == 'post' and cursor is not None:
                registry['views'][1]['filter'] = 'label:"mutated-on-post-page-2"'
                prior[0]['field'] = 'mutated-on-post-page-2'
            views = copy.deepcopy(state['views'])
            if cursor is None:
                return {
                    'project_id': self.PROJECT_ID,
                    'observation_id': observation_id,
                    'start_cursor': None,
                    'views': views[:1],
                    'has_next_page': True,
                    'end_cursor': 'p2',
                }
            return {
                'project_id': self.PROJECT_ID,
                'observation_id': observation_id,
                'start_cursor': cursor,
                'views': views[1:],
                'has_next_page': False,
                'end_cursor': None,
            }

        def apply_setting(_project_id, _view_name, field, expected_prior, new_value) -> None:
            writes.append(
                {
                    'expected_prior': copy.deepcopy(expected_prior),
                    'new_value': copy.deepcopy(new_value),
                }
            )
            state['views'][0][field] = copy.deepcopy(new_value)
            expected_prior[0]['direction'] = 'writer-clobbered'
            new_value[0]['direction'] = 'writer-clobbered'

        result = repair_paged_view_setting(
            registry,
            self.PROJECT_ID,
            auth,
            PagedViewRepairPorts(read_page=read_page, apply_setting=apply_setting),
            pre_observation_id='pre',
            pre_observed_at=self.NOW - 10,
            readback_observation_id='post',
            readback_observed_at=self.NOW - 9,
            now=self.NOW,
        )

        self.assertEqual(result['status'], 'verified')
        self.assertEqual(len(writes), 1)
        self.assertEqual(writes[0]['expected_prior'], [{'field': 'created_at', 'direction': 'desc'}])
        self.assertEqual(writes[0]['new_value'], [{'field': 'priority', 'direction': 'asc'}])
        self.assertEqual(result['receipt']['previous_value'], [{'field': 'created_at', 'direction': 'desc'}])
        self.assertEqual(result['receipt']['new_value'], [{'field': 'priority', 'direction': 'asc'}])
        self.assertEqual(result['receipt']['pre_observed_at'], self.NOW - 10)
        self.assertEqual(result['receipt']['post_observed_at'], self.NOW - 9)

    def test_paged_wrapper_rejects_unrelated_drift_even_if_registry_follows(self):
        expected = [{'field': 'priority', 'direction': 'asc'}]
        prior = [{'field': 'created_at', 'direction': 'desc'}]
        registry = _nested_registry(sort_by=expected)
        auth = self._auth(expected_value=expected, prior_observed_value=prior)
        state = _nested_inventory(self.PROJECT_ID, self.NOW - 10, sort_by=prior)

        def read_page(observation_id: str, cursor: str | None) -> dict[str, Any]:
            views = copy.deepcopy(state['views'])
            if cursor is None:
                return {
                    'project_id': self.PROJECT_ID,
                    'observation_id': observation_id,
                    'start_cursor': None,
                    'views': views[:1],
                    'has_next_page': True,
                    'end_cursor': 'p2',
                }
            return {
                'project_id': self.PROJECT_ID,
                'observation_id': observation_id,
                'start_cursor': cursor,
                'views': views[1:],
                'has_next_page': False,
                'end_cursor': None,
            }

        def apply_setting(_project_id, _view_name, field, _expected_prior, new_value) -> None:
            state['views'][0][field] = copy.deepcopy(new_value)
            state['views'][1]['filter'] = 'label:"unrelated-paged-drift"'
            registry['views'][1]['filter'] = 'label:"unrelated-paged-drift"'

        result = repair_paged_view_setting(
            registry,
            self.PROJECT_ID,
            auth,
            PagedViewRepairPorts(read_page=read_page, apply_setting=apply_setting),
            pre_observation_id='pre',
            pre_observed_at=self.NOW - 10,
            readback_observation_id='post',
            readback_observed_at=self.NOW - 9,
            now=self.NOW,
        )

        self.assertEqual(result['status'], 'failed_confirmation')
        self.assertTrue(result['applied'])
        self.assertEqual(result['reason'], 'unexpected_mutation')
        self.assertIsNone(result['receipt'])

    def test_invalid_nested_values_denied_before_callbacks(self):
        cyclic: list[Any] = []
        cyclic.append(cyclic)
        cases = [
            ('cyclic authorization expected', _nested_registry(), cyclic, ['old'], 'invalid_value'),
            ('non-finite authorization prior', _nested_registry(), [{'field': 'priority', 'direction': 'asc'}], [float('nan')], 'invalid_value'),
            ('non-string dict key in authorization', _nested_registry(), [{'field': 'priority', 'direction': 'asc'}], [{1: 'bad'}], 'invalid_value'),
            ('cyclic registry field', _nested_registry(sort_by=cyclic), ['new'], ['old'], 'invalid_registry'),
        ]
        for label, registry, expected, prior, reason in cases:
            with self.subTest(label=label):
                called = False

                def read_inventory() -> dict[str, Any]:
                    nonlocal called
                    called = True
                    raise AssertionError('callback must not run for invalid inputs')

                def apply_setting(*_args) -> None:
                    nonlocal called
                    called = True
                    raise AssertionError('apply must not run for invalid inputs')

                result = repair_view_setting(
                    registry,
                    self.PROJECT_ID,
                    self._auth(expected_value=expected, prior_observed_value=prior),
                    ViewRepairPorts(read_inventory=read_inventory, apply_setting=apply_setting),
                    now=self.NOW,
                )
                self.assertEqual(result['status'], 'denied')
                self.assertEqual(result['reason'], reason)
                self.assertFalse(result['applied'])
                self.assertIsNone(result['receipt'])
                self.assertFalse(called)


if __name__ == '__main__':
    unittest.main()
