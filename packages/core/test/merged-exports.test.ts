import { expect, expectTypeOf, it } from 'vitest';
import {
  ACCESS_FIRST_MAX_EVIDENCE,
  AccessFirstFindingSchema,
  accessFirstPrompt,
  createLearnedSuppression,
  matchLearnedSuppression,
  type LearnedSuppression,
  type DashboardReview,
  type DashboardReviewsResponse,
  type DashboardSessionResponse,
  type DashboardSnapshotResponse,
} from '../src/index.js';

it('preserves the AccessFirst and dashboard contracts at the package root', () => {
  expect(ACCESS_FIRST_MAX_EVIDENCE.keyboard).toBe('test_reproduced');
  expect(AccessFirstFindingSchema.safeParse({}).success).toBe(false);
  expect(accessFirstPrompt('ctr-shared-pr-context-v1\nexample')).toHaveLength(2);
  expectTypeOf<DashboardSessionResponse['csrf']>().toEqualTypeOf<string>();
  expectTypeOf<DashboardSnapshotResponse['state']>().toEqualTypeOf<'ready' | 'unavailable'>();
  expectTypeOf<DashboardReviewsResponse['reviews']>().toEqualTypeOf<readonly DashboardReview[]>();
});

it('keeps learned suppression available alongside AccessFirst at the package root', () => {
  expect(createLearnedSuppression).toBeTypeOf('function');
  expect(matchLearnedSuppression).toBeTypeOf('function');
  expectTypeOf(createLearnedSuppression).returns.toEqualTypeOf<LearnedSuppression>();
});
