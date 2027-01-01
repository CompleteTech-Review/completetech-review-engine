"""Preflight validation tests for offline paged view repair."""

from __future__ import annotations

import copy
import math
import sys
import unittest
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))

from planning_view_drift import load_registry  # noqa: E402
from reconciler_paged_view_repair import PagedViewRepairPorts, repair_paged_view_setting  # noqa: E402
from reconciler_view_repair import RepairAuthorization  # noqa: E402


_UNSET = object()


class PagedRepairPreflightTests(unittest.TestCase):
    PROJECT = 'PVT_ctr_planning_001'
    NOW = 1_700_000_100
    MAX_AGE = 100

    @classmethod
    def setUpClass(cls) -> None:
        cls.registry = load_registry(ROOT / 'planning/views.yaml')

    def setUp(self) -> None:
        self.views = [
            {
                key: copy.deepcopy(value)
                for key, value in view.items()
                if key in (
                    'name',
                    'layout',
                    'filter',
                    'group_by',
                    'vertical_group_by',
                    'sort_by',
                    'visible_fields',
                )
            }
            for view in self.registry['views']
        ]
        self.target = self.registry['views'][0]['name']
        self.prior = 'is:open label:"wrong"'
        next(v for v in self.views if v['name'] == self.target)['filter'] = self.prior
        next(v for v in self.views if v['name'] == self.target)['private_note'] = 'keep'
        self.reads: list[tuple[str, str | None]] = []
        self.writes: list[tuple[str, str, str, Any, Any]] = []

    def authorization(
        self,
        *,
        observed_at: Any = _UNSET,
        max_age_seconds: Any = _UNSET,
    ) -> RepairAuthorization:
        target = self.registry['views'][0]
        return RepairAuthorization(
            authorization_id='auth-preflight-1',
            authorized_by='owner',
            project_id=self.PROJECT,
            view_name=self.target,
            field='filter',
            expected_value=target['filter'],
            prior_observed_value=self.prior,
            observed_at=self.NOW - 20 if observed_at is _UNSET else observed_at,
            max_age_seconds=self.MAX_AGE if max_age_seconds is _UNSET else max_age_seconds,
        )

    def make_ports(self, *, post_page2_mutation: Any = None) -> PagedViewRepairPorts:
        def read_page(observation_id: str, cursor: str | None) -> Any:
            self.reads.append((observation_id, cursor))
            ordered = copy.deepcopy(self.views)
            split = max(1, len(ordered) // 2)
            if cursor is None:
                batch, more, end = ordered[:split], True, 'page-2'
            else:
                batch, more, end = ordered[split:], False, None
            page: Any = {
                'project_id': self.PROJECT,
                'observation_id': observation_id,
                'start_cursor': cursor,
                'views': batch,
                'has_next_page': more,
                'end_cursor': end,
            }
            if post_page2_mutation is not None and observation_id == 'post' and cursor is not None:
                page = post_page2_mutation(page)
            return page

        def apply(project: str, name: str, field: str, prior: Any, value: Any) -> None:
            self.writes.append((project, name, field, prior, value))
            target = next(v for v in self.views if v['name'] == name)
            self.assertEqual(target[field], prior)
            target[field] = copy.deepcopy(value)

        return PagedViewRepairPorts(read_page=read_page, apply_setting=apply)

    def run_repair(
        self,
        *,
        pre_id: Any = 'pre',
        pre_at: Any = _UNSET,
        post_id: Any = 'post',
        post_at: Any = _UNSET,
        now: Any = _UNSET,
        max_pages: Any = 50,
        max_views: Any = 500,
        authorization: Any = _UNSET,
        post_page2_mutation: Any = None,
    ) -> dict[str, Any]:
        return repair_paged_view_setting(
            self.registry,
            self.PROJECT,
            self.authorization() if authorization is _UNSET else authorization,
            self.make_ports(post_page2_mutation=post_page2_mutation),
            pre_observation_id=pre_id,
            pre_observed_at=self.NOW - 10 if pre_at is _UNSET else pre_at,
            readback_observation_id=post_id,
            readback_observed_at=self.NOW - 5 if post_at is _UNSET else post_at,
            now=self.NOW if now is _UNSET else now,
            max_pages=max_pages,
            max_views=max_views,
        )

    def test_blank_or_non_string_observation_ids_perform_zero_reads_and_writes(self) -> None:
        cases = [
            ('pre_empty', '', 'post'),
            ('pre_spaces', '   \t ', 'post'),
            ('pre_non_str', 123, 'post'),
            ('post_empty', 'pre', ''),
            ('post_spaces', 'pre', '   \n '),
            ('post_none', 'pre', None),
            ('both_empty', '', ''),
            ('reused', 'same-id', 'same-id'),
        ]
        for label, pre_id, post_id in cases:
            with self.subTest(case=label):
                self.setUp()
                result = self.run_repair(pre_id=pre_id, post_id=post_id)
                self.assertEqual(result['status'], 'denied')
                self.assertFalse(result['applied'])
                self.assertIsNone(result['receipt'])
                self.assertEqual(self.reads, [])
                self.assertEqual(self.writes, [])
                expected_reason = 'observation_id_reused' if label == 'reused' else 'invalid_observation_id'
                self.assertEqual(result['reason'], expected_reason)

    def test_invalid_numbers_perform_zero_reads_and_writes(self) -> None:
        bad_values = [math.nan, math.inf, -math.inf, True, False, '1700000090', None]
        for target in ('pre_at', 'post_at', 'now'):
            for value in bad_values:
                with self.subTest(target=target, value=value):
                    self.reads.clear()
                    self.writes.clear()
                    result = self.run_repair(**{target: value})
                    self.assertEqual(result['status'], 'denied')
                    self.assertFalse(result['applied'])
                    self.assertIsNone(result['receipt'])
                    self.assertEqual(self.reads, [])
                    self.assertEqual(self.writes, [])

    def test_invalid_authorization_max_age_and_bounds_perform_zero_reads_and_writes(self) -> None:
        for max_age in (-1, math.nan, math.inf, True, '100', None):
            with self.subTest(max_age=max_age):
                self.reads.clear()
                self.writes.clear()
                auth = self.authorization(max_age_seconds=max_age)
                result = self.run_repair(authorization=auth)
                self.assertEqual(result['status'], 'denied')
                self.assertFalse(result['applied'])
                self.assertIsNone(result['receipt'])
                self.assertEqual(self.reads, [])
                self.assertEqual(self.writes, [])

        for kw in (
            {'max_pages': 0},
            {'max_pages': -1},
            {'max_pages': True},
            {'max_pages': 1.5},
            {'max_views': 0},
            {'max_views': -1},
            {'max_views': False},
            {'max_views': 2.0},
        ):
            with self.subTest(bounds=kw):
                self.reads.clear()
                self.writes.clear()
                result = self.run_repair(**kw)
                self.assertEqual(result['status'], 'denied')
                self.assertFalse(result['applied'])
                self.assertIsNone(result['receipt'])
                self.assertEqual(self.reads, [])
                self.assertEqual(self.writes, [])

    def test_stale_future_and_reversed_captures_perform_zero_reads_and_writes(self) -> None:
        cases = [
            ('pre_stale', self.NOW - self.MAX_AGE - 1, self.NOW - 5, 'stale_inventory'),
            ('post_stale', self.NOW - 10, self.NOW - self.MAX_AGE - 1, 'readback_before_pre_observation'),
            ('both_stale', self.NOW - self.MAX_AGE - 10, self.NOW - self.MAX_AGE - 1, 'stale_inventory'),
            ('pre_future', self.NOW + 1, self.NOW + 2, 'stale_inventory'),
            ('post_future', self.NOW - 10, self.NOW + 1, 'readback_stale'),
            ('reversed_fresh', self.NOW - 5, self.NOW - 6, 'readback_before_pre_observation'),
        ]
        for label, pre_at, post_at, reason in cases:
            with self.subTest(case=label):
                self.setUp()
                result = self.run_repair(pre_at=pre_at, post_at=post_at)
                self.assertEqual(result['status'], 'denied')
                self.assertFalse(result['applied'])
                self.assertEqual(result['reason'], reason)
                self.assertIsNone(result['receipt'])
                self.assertEqual(self.reads, [])
                self.assertEqual(self.writes, [])

    def test_valid_repair_at_inclusive_freshness_boundaries(self) -> None:
        boundary_cases = [
            ('both_at_oldest_edge', self.NOW - self.MAX_AGE, self.NOW - self.MAX_AGE),
            ('oldest_pre_to_now_post', self.NOW - self.MAX_AGE, self.NOW),
            ('both_at_now', self.NOW, self.NOW),
        ]
        for label, pre_at, post_at in boundary_cases:
            with self.subTest(case=label):
                self.setUp()
                auth = self.authorization(observed_at=self.NOW - self.MAX_AGE)
                result = self.run_repair(authorization=auth, pre_at=pre_at, post_at=post_at)
                self.assertEqual(result['status'], 'verified')
                self.assertTrue(result['applied'])
                self.assertIsNotNone(result['receipt'])
                self.assertEqual(result['receipt']['pre_observed_at'], pre_at)
                self.assertEqual(result['receipt']['post_observed_at'], post_at)
                self.assertEqual(result['receipt']['verified_at'], self.NOW)
                self.assertEqual(len(self.writes), 1)
                self.assertEqual(
                    next(v for v in self.views if v['name'] == self.target)['private_note'],
                    'keep',
                )

    def test_malformed_second_page_after_valid_preflight_has_no_verified_receipt(self) -> None:
        mutations = [
            ('mismatched_observation_id', lambda p: {**p, 'observation_id': 'other'}),
            ('mismatched_project_id', lambda p: {**p, 'project_id': 'PVT_other'}),
            ('bad_start_cursor', lambda p: {**p, 'start_cursor': 'wrong-cursor'}),
            ('non_bool_has_next_page', lambda p: {**p, 'has_next_page': 'false'}),
            ('views_not_list', lambda p: {**p, 'views': 'not-a-list'}),
            ('invalid_view_setting', lambda p: {
                **p,
                'views': [{**p['views'][0], 'filter': math.nan}, *p['views'][1:]],
            }),
        ]
        for label, mutate in mutations:
            with self.subTest(case=label):
                self.setUp()
                result = self.run_repair(post_page2_mutation=mutate)
                self.assertEqual(result['status'], 'failed_confirmation')
                self.assertTrue(result['applied'])
                self.assertEqual(result['reason'], 'readback_incomplete')
                self.assertIsNone(result['receipt'])
                self.assertEqual(len(self.writes), 1)
                self.assertEqual(
                    [obs for obs, _ in self.reads],
                    ['pre', 'pre', 'post', 'post'],
                )


if __name__ == '__main__':
    unittest.main()
