import copy
import sys
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))

from planning_view_drift import load_registry  # noqa: E402
from reconciler_view_repair import (  # noqa: E402
    RepairAuthorization,
    ViewRepairPorts,
    repair_view_setting,
)


class FakeViewStore:
    """In-memory local port fixture with no network or GitHub access."""

    def __init__(self, inventory: dict[str, Any], *, supported_fields=None):
        self.state = copy.deepcopy(inventory)
        self.apply_calls: list[dict[str, Any]] = []
        self.read_calls = 0
        self.supported_fields = supported_fields
        self.on_apply = None
        self.on_read = None

    def read_inventory(self) -> dict[str, Any]:
        self.read_calls += 1
        if self.on_read is not None:
            return self.on_read(self.read_calls, copy.deepcopy(self.state))
        return copy.deepcopy(self.state)

    def apply_setting(
        self,
        project_id: str,
        view_name: str,
        field: str,
        expected_prior_value: Any,
        new_value: Any,
    ) -> None:
        self.apply_calls.append(
            {
                'project_id': project_id,
                'view_name': view_name,
                'field': field,
                'expected_prior_value': copy.deepcopy(expected_prior_value),
                'new_value': copy.deepcopy(new_value),
            }
        )
        if self.on_apply is not None:
            self.on_apply(self.state, project_id, view_name, field, expected_prior_value, new_value)
            return
        for view in self.state['views']:
            if view['name'] == view_name:
                view[field] = copy.deepcopy(new_value)
                break
        self.state['observed_at'] += 1

    def ports(self) -> ViewRepairPorts:
        if self.supported_fields is None:
            return ViewRepairPorts(
                read_inventory=self.read_inventory,
                apply_setting=self.apply_setting,
            )
        return ViewRepairPorts(
            read_inventory=self.read_inventory,
            apply_setting=self.apply_setting,
            supported_fields=frozenset(self.supported_fields),
        )


class ReconcilerViewRepairTests(unittest.TestCase):
    PROJECT_ID = 'PVT_ctr_planning_001'
    NOW = 1_700_000_100

    @classmethod
    def setUpClass(cls):
        cls.registry = load_registry(ROOT / 'planning/views.yaml')

    def inventory(self, *, project_id: str | None = None, observed_at: float | None = None):
        fields = (
            'name',
            'layout',
            'filter',
            'group_by',
            'vertical_group_by',
            'sort_by',
            'visible_fields',
        )
        views = [
            {key: copy.deepcopy(view[key]) for key in fields if key in view}
            for view in self.registry['views']
        ]
        # Include an unmanaged setting on the target view and an extra unmanaged view.
        views[0]['custom_owner_note'] = 'preserve-me'
        views.append(
            {
                'name': 'Local Scratch View',
                'layout': 'board',
                'filter': 'assignee:@me',
                'custom_flag': True,
            }
        )
        return {
            'project_id': self.PROJECT_ID if project_id is None else project_id,
            'observed_at': self.NOW - 10 if observed_at is None else observed_at,
            'complete': True,
            'views': views,
        }

    def auth(self, **overrides: Any) -> RepairAuthorization:
        target = self.registry['views'][0]
        params = {
            'authorization_id': 'auth-001',
            'authorized_by': 'owner@example.invalid',
            'project_id': self.PROJECT_ID,
            'view_name': target['name'],
            'field': 'filter',
            'expected_value': copy.deepcopy(target['filter']),
            'prior_observed_value': 'is:open label:"wrong"',
            'observed_at': self.NOW - 20,
            'max_age_seconds': 300,
        }
        params.update(overrides)
        return RepairAuthorization(**params)

    def test_successful_repair_applies_single_setting_and_emits_verified_receipt(self):
        registry_before = copy.deepcopy(self.registry)
        inv = self.inventory()
        inv['views'][0]['filter'] = 'is:open label:"wrong"'
        # Unrelated view also has drift; it must remain untouched.
        inv['views'][1]['filter'] = 'label:"unrelated-drift"'
        store = FakeViewStore(inv)

        result = repair_view_setting(
            self.registry,
            self.PROJECT_ID,
            self.auth(),
            store.ports(),
            now=self.NOW,
        )

        self.assertEqual(result['status'], 'verified')
        self.assertTrue(result['applied'])
        self.assertEqual(result['unresolved'], [])
        self.assertEqual(len(store.apply_calls), 1)
        self.assertEqual(store.read_calls, 2)
        call = store.apply_calls[0]
        self.assertEqual(call['project_id'], self.PROJECT_ID)
        self.assertEqual(call['view_name'], self.registry['views'][0]['name'])
        self.assertEqual(call['field'], 'filter')
        self.assertEqual(call['expected_prior_value'], 'is:open label:"wrong"')
        self.assertEqual(call['new_value'], self.registry['views'][0]['filter'])

        # Unrelated view drift and unmanaged settings are preserved.
        self.assertEqual(store.state['views'][0]['custom_owner_note'], 'preserve-me')
        self.assertEqual(store.state['views'][1]['filter'], 'label:"unrelated-drift"')
        self.assertEqual(store.state['views'][-1]['name'], 'Local Scratch View')
        self.assertTrue(store.state['views'][-1]['custom_flag'])
        # Approved registry is never mutated.
        self.assertEqual(self.registry, registry_before)

        receipt = result['receipt']
        self.assertIsNotNone(receipt)
        self.assertEqual(receipt['status'], 'verified')
        self.assertEqual(receipt['project_id'], self.PROJECT_ID)
        self.assertEqual(receipt['view_name'], self.registry['views'][0]['name'])
        self.assertEqual(receipt['field'], 'filter')
        self.assertEqual(receipt['previous_value'], 'is:open label:"wrong"')
        self.assertEqual(receipt['new_value'], self.registry['views'][0]['filter'])
        self.assertEqual(receipt['authorization_id'], 'auth-001')
        self.assertEqual(receipt['authorized_by'], 'owner@example.invalid')
        self.assertEqual(receipt['pre_observed_at'], self.NOW - 10)
        self.assertEqual(receipt['post_observed_at'], self.NOW - 9)
        self.assertEqual(receipt['verified_at'], self.NOW)
        self.assertTrue(receipt['preserved_other_views'])
        self.assertTrue(receipt['preserved_unmanaged_settings'])

    def test_readback_must_be_fresh_at_verification_time(self):
        def base_store():
            inv = self.inventory()
            inv['views'][0]['filter'] = 'is:open label:"wrong"'
            return FakeViewStore(inv)

        for label, observed_at in (
            ('future', self.NOW + 1),
            ('backwards', self.NOW - 11),
            ('invalid', float('nan')),
        ):
            with self.subTest(label=label):
                store = base_store()

                def set_readback_time(count, state):
                    if count == 2:
                        state['observed_at'] = observed_at
                    return state

                store.on_read = set_readback_time
                result = repair_view_setting(
                    self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
                )

                self.assertEqual(result['status'], 'failed_confirmation')
                self.assertTrue(result['applied'])
                self.assertEqual(result['reason'], 'readback_stale')
                self.assertEqual(len(store.apply_calls), 1)
                self.assertIsNone(result['receipt'])

        # A read-back captured exactly at the supplied verification time is fresh.
        store = base_store()

        def current_readback(count, state):
            if count == 2:
                state['observed_at'] = self.NOW
            return state

        store.on_read = current_readback
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'verified')
        self.assertEqual(len(store.apply_calls), 1)
        self.assertEqual(result['receipt']['post_observed_at'], self.NOW)

    def test_successful_replay_after_repair_does_not_reapply(self):
        inv = self.inventory()
        inv['views'][0]['filter'] = 'is:open label:"wrong"'
        store = FakeViewStore(inv)

        first = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(first['status'], 'verified')
        self.assertEqual(len(store.apply_calls), 1)

        replay = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(replay['status'], 'already_aligned')
        self.assertFalse(replay['applied'])
        self.assertIsNone(replay['receipt'])
        self.assertEqual(len(store.apply_calls), 1)

    def test_uses_compare_views_from_planning_view_drift(self):
        inv = self.inventory()
        inv['views'][0]['filter'] = 'is:open label:"wrong"'
        store = FakeViewStore(inv)

        with patch('reconciler_view_repair.compare_views', wraps=__import__('planning_view_drift').compare_views) as spy:
            result = repair_view_setting(
                self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
            )

        self.assertEqual(result['status'], 'verified')
        self.assertEqual(spy.call_count, 2)

    def test_denied_scope_cases_perform_no_writes(self):
        inv = self.inventory()
        inv['views'][0]['filter'] = 'is:open label:"wrong"'

        cases = [
            ('auth project mismatch', self.PROJECT_ID, self.auth(project_id='PVT_other'), inv, 'project_mismatch'),
            ('inventory project mismatch', self.PROJECT_ID, self.auth(), self.inventory(project_id='PVT_other'), 'project_mismatch'),
            ('missing inventory project', self.PROJECT_ID, self.auth(), {**inv, 'project_id': None}, 'project_mismatch'),
            ('registry value mismatch', self.PROJECT_ID, self.auth(expected_value='override-attempt'), inv, 'registry_value_mismatch'),
            ('unknown view', self.PROJECT_ID, self.auth(view_name='Nonexistent View'), inv, 'unknown_view'),
            ('empty authorization id', self.PROJECT_ID, self.auth(authorization_id='  '), inv, 'invalid_authorization'),
            ('empty authorizer', self.PROJECT_ID, self.auth(authorized_by=''), inv, 'invalid_authorization'),
            ('prior equals registry', self.PROJECT_ID, self.auth(prior_observed_value=''), inv, 'no_divergence_authorized'),
        ]
        for label, project_id, auth, capture, reason in cases:
            with self.subTest(label=label):
                store = FakeViewStore(capture)
                result = repair_view_setting(
                    self.registry, project_id, auth, store.ports(), now=self.NOW
                )
                self.assertEqual(result['status'], 'denied')
                self.assertEqual(result['reason'], reason)
                self.assertFalse(result['applied'])
                self.assertIsNone(result['receipt'])
                self.assertEqual(store.apply_calls, [])

    def test_ambiguous_missing_and_incomplete_observations_unresolved(self):
        # Ambiguous target view
        ambiguous = self.inventory()
        ambiguous['views'][0]['filter'] = 'is:open label:"wrong"'
        ambiguous['views'].append(copy.deepcopy(ambiguous['views'][0]))
        store = FakeViewStore(ambiguous)
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'unresolved')
        self.assertEqual(result['reason'], 'ambiguous_view')
        self.assertEqual(store.apply_calls, [])

        # Missing target view (never creates views)
        missing = self.inventory()
        missing['views'].pop(0)
        store = FakeViewStore(missing)
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'unresolved')
        self.assertEqual(result['reason'], 'missing_view')
        self.assertEqual(store.apply_calls, [])

        # Missing target view when an unrelated registry view is also ambiguous
        missing_with_other_ambig = self.inventory()
        missing_with_other_ambig['views'].pop(0)
        missing_with_other_ambig['views'].append(copy.deepcopy(missing_with_other_ambig['views'][0]))
        store = FakeViewStore(missing_with_other_ambig)
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'unresolved')
        self.assertEqual(result['reason'], 'missing_view')
        self.assertEqual(store.apply_calls, [])

        # Incomplete capture
        incomplete = self.inventory()
        incomplete['complete'] = False
        incomplete['views'][0]['filter'] = 'is:open label:"wrong"'
        store = FakeViewStore(incomplete)
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'unresolved')
        self.assertEqual(result['reason'], 'incomplete_inventory')
        self.assertEqual(store.apply_calls, [])

        # Unobserved target field
        unobserved = self.inventory()
        del unobserved['views'][0]['filter']
        store = FakeViewStore(unobserved)
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'unresolved')
        self.assertEqual(result['reason'], 'unobserved_field')
        self.assertEqual(store.apply_calls, [])

    def test_unsupported_and_undeclared_settings_kept_unresolved(self):
        inv = self.inventory()
        inv['views'][0]['filter'] = 'is:open label:"wrong"'

        # Field not in OBSERVABLE_FIELDS
        store = FakeViewStore(inv)
        result = repair_view_setting(
            self.registry,
            self.PROJECT_ID,
            self.auth(field='purpose', expected_value='x', prior_observed_value='y'),
            store.ports(),
            now=self.NOW,
        )
        self.assertEqual(result['status'], 'unresolved')
        self.assertEqual(result['reason'], 'unsupported_field')
        self.assertEqual(store.apply_calls, [])

        # Field excluded by port's supported_fields
        store = FakeViewStore(inv, supported_fields=('layout',))
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'unresolved')
        self.assertEqual(result['reason'], 'unsupported_field')
        self.assertEqual(store.apply_calls, [])

        # Observable field not declared for this view in the registry
        store = FakeViewStore(inv)
        result = repair_view_setting(
            self.registry,
            self.PROJECT_ID,
            self.auth(
                field='vertical_group_by',
                expected_value='Status',
                prior_observed_value='Priority',
            ),
            store.ports(),
            now=self.NOW,
        )
        self.assertEqual(result['status'], 'unresolved')
        self.assertEqual(result['reason'], 'undeclared_field')
        self.assertEqual(store.apply_calls, [])

    def test_drift_since_authorization_and_stale_observations_denied(self):
        # Third value observed since authorization
        inv = self.inventory()
        inv['views'][0]['filter'] = 'status:"In review"'
        store = FakeViewStore(inv)
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'denied')
        self.assertEqual(result['reason'], 'drift_since_authorization')
        self.assertEqual(store.apply_calls, [])

        # Stale authorization prior observation
        inv = self.inventory()
        inv['views'][0]['filter'] = 'is:open label:"wrong"'
        store = FakeViewStore(inv)
        result = repair_view_setting(
            self.registry,
            self.PROJECT_ID,
            self.auth(observed_at=self.NOW - 301, max_age_seconds=300),
            store.ports(),
            now=self.NOW,
        )
        self.assertEqual(result['status'], 'denied')
        self.assertEqual(result['reason'], 'stale_prior_observation')
        self.assertEqual(store.apply_calls, [])

        # Stale fresh inventory
        stale_inv = self.inventory(observed_at=self.NOW - 301)
        stale_inv['views'][0]['filter'] = 'is:open label:"wrong"'
        store = FakeViewStore(stale_inv)
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'denied')
        self.assertEqual(result['reason'], 'stale_inventory')
        self.assertEqual(store.apply_calls, [])

        # Future observation timestamp rejected
        future_inv = self.inventory(observed_at=self.NOW + 5)
        future_inv['views'][0]['filter'] = 'is:open label:"wrong"'
        store = FakeViewStore(future_inv)
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'denied')
        self.assertEqual(result['reason'], 'stale_inventory')
        self.assertEqual(store.apply_calls, [])

    def test_failed_confirmation_and_apply_errors_emit_no_receipt(self):
        def base_store():
            inv = self.inventory()
            inv['views'][0]['filter'] = 'is:open label:"wrong"'
            return FakeViewStore(inv)

        # Apply raises
        store = base_store()
        def boom(*_args):
            raise RuntimeError('local write refused')
        store.on_apply = boom
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'failed_apply')
        self.assertFalse(result['applied'])
        self.assertIsNone(result['receipt'])

        # Read-back raises
        store = base_store()
        def fail_second_read(count, state):
            if count == 2:
                raise RuntimeError('readback unavailable')
            return state
        store.on_read = fail_second_read
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'failed_confirmation')
        self.assertTrue(result['applied'])
        self.assertEqual(result['reason'], 'readback_error')
        self.assertIsNone(result['receipt'])

        # Write did not stick
        store = base_store()
        def noop_write(state, *_args):
            state['observed_at'] += 1
        store.on_apply = noop_write
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'failed_confirmation')
        self.assertEqual(result['reason'], 'readback_mismatch')
        self.assertIsNone(result['receipt'])

        # Read-back shows incomplete inventory
        store = base_store()
        def incomplete_after(count, state):
            if count == 2:
                state['complete'] = False
            return state
        store.on_read = incomplete_after
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'failed_confirmation')
        self.assertEqual(result['reason'], 'readback_incomplete')
        self.assertIsNone(result['receipt'])

        # Read-back shows older timestamp than pre-write capture
        store = base_store()
        def stale_readback(state, _p, view_name, field, _prior, new_value):
            for view in state['views']:
                if view['name'] == view_name:
                    view[field] = copy.deepcopy(new_value)
            state['observed_at'] -= 1
        store.on_apply = stale_readback
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'failed_confirmation')
        self.assertEqual(result['reason'], 'readback_stale')
        self.assertIsNone(result['receipt'])

        # Read-back shows unrelated view mutated
        store = base_store()
        def clobber_other_view(state, _p, view_name, field, _prior, new_value):
            for view in state['views']:
                if view['name'] == view_name:
                    view[field] = copy.deepcopy(new_value)
            state['views'][1]['filter'] = 'accidentally-overwritten'
            state['observed_at'] += 1
        store.on_apply = clobber_other_view
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'failed_confirmation')
        self.assertEqual(result['reason'], 'unexpected_mutation')
        self.assertIsNone(result['receipt'])

        # Read-back shows unmanaged setting on target view mutated
        store = base_store()
        def clobber_unmanaged(state, _p, view_name, field, _prior, new_value):
            for view in state['views']:
                if view['name'] == view_name:
                    view[field] = copy.deepcopy(new_value)
                    view['custom_owner_note'] = 'corrupted'
            state['observed_at'] += 1
        store.on_apply = clobber_unmanaged
        result = repair_view_setting(
            self.registry, self.PROJECT_ID, self.auth(), store.ports(), now=self.NOW
        )
        self.assertEqual(result['status'], 'failed_confirmation')
        self.assertEqual(result['reason'], 'unexpected_mutation')
        self.assertIsNone(result['receipt'])


if __name__ == '__main__':
    unittest.main()
