import { describe, expect, it } from 'vitest';
import {
  LOCK_CONDITION_NOTIFY_CARDINALITY_VERSION,
  compareLockConditionNotifyCardinality,
  type ConditionNotifyEvent,
  type ConditionWaitCohort,
  type LockConditionNotifyCardinalityInput,
} from '../src/lock-condition-notify-cardinality.js';

const loc = (line: number, file = 'src/queue.ts', column?: number) =>
  column === undefined ? { file, line } : { file, line, column };

const cohort = (overrides: Partial<ConditionWaitCohort> = {}): ConditionWaitCohort => ({
  cohortId: 'cohort:workers',
  conditionId: 'cv:ready',
  waiterIds: ['w1', 'w2', 'w3'],
  predicateTrueForAll: true,
  noNewWaiters: true,
  ...overrides,
});

const event = (overrides: Partial<ConditionNotifyEvent> = {}): ConditionNotifyEvent => ({
  siteId: 'site:notify-1',
  cohortId: 'cohort:workers',
  conditionId: 'cv:ready',
  order: 0,
  kind: 'broadcast',
  location: loc(42),
  ...overrides,
});

const run = (input: LockConditionNotifyCardinalityInput) =>
  compareLockConditionNotifyCardinality(input);

describe('lock condition notify cardinality', () => {
  it('detects a broadcast replaced by too few single notifications and attributes uncovered count', () => {
    const result = run({
      cohorts: [cohort()],
      before: { complete: true, events: [event({ siteId: 'site:old', kind: 'broadcast' })] },
      after: {
        complete: true,
        events: [
          event({
            siteId: 'site:new-single',
            kind: 'single',
            location: loc(58, 'src/queue.ts', 7),
          }),
        ],
      },
    });

    expect(result.checkerVersion).toBe(LOCK_CONDITION_NOTIFY_CARDINALITY_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.truncated).toBe(false);
    expect(result.inconclusive).toEqual([]);
    expect(result.findings).toEqual([
      {
        cohortId: 'cohort:workers',
        conditionId: 'cv:ready',
        reason: 'broadcast-replaced-with-insufficient-singles',
        waiterCount: 3,
        afterSingleCount: 1,
        uncoveredCount: 2,
        sourceSiteId: 'site:new-single',
        sourceLocation: { file: 'src/queue.ts', line: 58, column: 7 },
        beforeEvents: [
          {
            siteId: 'site:old',
            order: 0,
            kind: 'broadcast',
            location: { file: 'src/queue.ts', line: 42 },
          },
        ],
        afterEvents: [
          {
            siteId: 'site:new-single',
            order: 0,
            kind: 'single',
            location: { file: 'src/queue.ts', line: 58, column: 7 },
          },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.summary).not.toMatch(/deadlock/i);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.findings)).toBe(true);
    expect(Object.isFrozen(result.findings[0]!)).toBe(true);
  });

  it('reports uncovered count when a broadcast is removed with zero notifications', () => {
    const result = run({
      cohorts: [cohort({ waiterIds: ['w1', 'w2'] })],
      before: {
        complete: true,
        events: [event({ siteId: 'site:removed-bcast', location: loc(30) })],
      },
      after: { complete: true, events: [] },
    });

    expect(result.inconclusive).toEqual([]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      cohortId: 'cohort:workers',
      conditionId: 'cv:ready',
      waiterCount: 2,
      afterSingleCount: 0,
      uncoveredCount: 2,
      sourceSiteId: 'site:removed-bcast',
      sourceLocation: { file: 'src/queue.ts', line: 30 },
    });
  });

  it('allows multiple single notifications that cover every waiter before the end of the sequence', () => {
    const result = run({
      cohorts: [cohort({ waiterIds: ['w1', 'w2', 'w3'] })],
      before: { complete: true, events: [event({ kind: 'broadcast' })] },
      after: {
        complete: true,
        events: [
          event({ siteId: 'site:s1', order: 0, kind: 'single', location: loc(50) }),
          event({ siteId: 'site:s2', order: 1, kind: 'single', location: loc(51) }),
          event({ siteId: 'site:s3', order: 2, kind: 'single', location: loc(52) }),
        ],
      },
    });

    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('allows repeated calls from the same source site with distinct orders', () => {
    const result = run({
      cohorts: [cohort({ waiterIds: ['w1', 'w2'] })],
      before: { complete: true, events: [event({ kind: 'broadcast' })] },
      after: {
        complete: true,
        events: [
          event({ siteId: 'site:loop-signal', order: 0, kind: 'single', location: loc(60) }),
          event({ siteId: 'site:loop-signal', order: 1, kind: 'single', location: loc(60) }),
        ],
      },
    });

    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('reports when multiple single notifications are still fewer than the waiters', () => {
    const result = run({
      cohorts: [cohort({ waiterIds: ['w1', 'w2', 'w3', 'w4'] })],
      before: { complete: true, events: [event({ kind: 'broadcast' })] },
      after: {
        complete: true,
        events: [
          event({ siteId: 'site:s2', order: 2, kind: 'single', location: loc(70) }),
          event({ siteId: 'site:s1', order: 1, kind: 'single', location: loc(65) }),
        ],
      },
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      waiterCount: 4,
      afterSingleCount: 2,
      uncoveredCount: 2,
      sourceSiteId: 'site:s1',
      sourceLocation: { file: 'src/queue.ts', line: 65 },
    });
  });

  it('does not flag when a later broadcast occurs before the declared end of the sequence', () => {
    const result = run({
      cohorts: [cohort({ waiterIds: ['w1', 'w2', 'w3'] })],
      before: { complete: true, events: [event({ kind: 'broadcast' })] },
      after: {
        complete: true,
        events: [
          event({ siteId: 'site:s1', order: 0, kind: 'single', location: loc(50) }),
          event({ siteId: 'site:later-bcast', order: 1, kind: 'broadcast', location: loc(55) }),
        ],
      },
    });

    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('does not flag a single notification when there is exactly one waiter', () => {
    const result = run({
      cohorts: [cohort({ waiterIds: ['only-waiter'] })],
      before: { complete: true, events: [event({ kind: 'broadcast' })] },
      after: {
        complete: true,
        events: [event({ siteId: 'site:one', order: 0, kind: 'single', location: loc(44) })],
      },
    });

    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('keeps independent conditions isolated', () => {
    const cohortA = cohort({
      cohortId: 'cohort:a',
      conditionId: 'cv:a',
      waiterIds: ['a1', 'a2'],
    });
    const cohortB = cohort({
      cohortId: 'cohort:b',
      conditionId: 'cv:b',
      waiterIds: ['b1', 'b2', 'b3'],
    });

    const result = run({
      cohorts: [cohortA, cohortB],
      before: {
        complete: true,
        events: [
          event({
            siteId: 'a-before',
            cohortId: 'cohort:a',
            conditionId: 'cv:a',
            kind: 'broadcast',
          }),
          event({
            siteId: 'b-before',
            cohortId: 'cohort:b',
            conditionId: 'cv:b',
            kind: 'broadcast',
          }),
        ],
      },
      after: {
        complete: true,
        events: [
          event({
            siteId: 'a-after-1',
            cohortId: 'cohort:a',
            conditionId: 'cv:a',
            order: 0,
            kind: 'single',
            location: loc(10),
          }),
          event({
            siteId: 'a-after-2',
            cohortId: 'cohort:a',
            conditionId: 'cv:a',
            order: 1,
            kind: 'single',
            location: loc(11),
          }),
          event({
            siteId: 'a-after-3',
            cohortId: 'cohort:a',
            conditionId: 'cv:a',
            order: 2,
            kind: 'single',
            location: loc(12),
          }),
          event({
            siteId: 'b-after-1',
            cohortId: 'cohort:b',
            conditionId: 'cv:b',
            order: 0,
            kind: 'single',
            location: loc(20),
          }),
        ],
      },
    });

    expect(result.inconclusive).toEqual([]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      cohortId: 'cohort:b',
      conditionId: 'cv:b',
      waiterCount: 3,
      afterSingleCount: 1,
      uncoveredCount: 2,
      sourceSiteId: 'b-after-1',
    });
  });

  it('does not report when before did not broadcast', () => {
    const result = run({
      cohorts: [cohort({ waiterIds: ['w1', 'w2', 'w3'] })],
      before: { complete: true, events: [event({ kind: 'single' })] },
      after: { complete: true, events: [event({ kind: 'single' })] },
    });

    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('marks incomplete cohorts as inconclusive instead of flagging them', () => {
    const result = run({
      cohorts: [
        cohort({ cohortId: 'cohort:pred', conditionId: 'cv:pred', predicateTrueForAll: false }),
        cohort({ cohortId: 'cohort:entry', conditionId: 'cv:entry', noNewWaiters: false }),
      ],
      before: {
        complete: true,
        events: [
          event({
            siteId: 'p-b',
            cohortId: 'cohort:pred',
            conditionId: 'cv:pred',
            kind: 'broadcast',
          }),
          event({
            siteId: 'e-b',
            cohortId: 'cohort:entry',
            conditionId: 'cv:entry',
            kind: 'broadcast',
          }),
        ],
      },
      after: {
        complete: true,
        events: [
          event({ siteId: 'p-a', cohortId: 'cohort:pred', conditionId: 'cv:pred', kind: 'single' }),
          event({
            siteId: 'e-a',
            cohortId: 'cohort:entry',
            conditionId: 'cv:entry',
            kind: 'single',
          }),
        ],
      },
    });

    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([
      { cohortId: 'cohort:entry', conditionId: 'cv:entry', reason: 'incomplete-cohort' },
      { cohortId: 'cohort:pred', conditionId: 'cv:pred', reason: 'incomplete-cohort' },
    ]);
  });

  it('marks incomplete sequences as inconclusive without emitting findings', () => {
    const result = run({
      cohorts: [cohort()],
      before: { complete: false, events: [event({ kind: 'broadcast' })] },
      after: { complete: true, events: [event({ kind: 'single' })] },
    });

    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([{ reason: 'incomplete-sequence' }]);
  });

  it('marks ambiguous wake semantics as inconclusive when notification kind is unknown', () => {
    const result = run({
      cohorts: [cohort()],
      before: { complete: true, events: [event({ kind: 'broadcast' })] },
      after: {
        complete: true,
        events: [
          event({ siteId: 's1', order: 0, kind: 'single', location: loc(50) }),
          event({ siteId: 's2', order: 1, kind: 'unknown', location: loc(51) }),
        ],
      },
    });

    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([
      { cohortId: 'cohort:workers', conditionId: 'cv:ready', reason: 'ambiguous-wake-semantics' },
    ]);
  });

  it('rejects duplicate waiters, undeclared cohorts, mismatched conditions, and bad locations', () => {
    expect(() =>
      run({
        cohorts: [cohort({ waiterIds: ['w1', 'w1'] })],
        before: { complete: true, events: [] },
        after: { complete: true, events: [] },
      }),
    ).toThrow(/invalid_input/);

    expect(() =>
      run({
        cohorts: [cohort({ waiterIds: [] })],
        before: { complete: true, events: [] },
        after: { complete: true, events: [] },
      }),
    ).toThrow(/invalid_input/);

    expect(() =>
      run({
        cohorts: [cohort()],
        before: { complete: true, events: [event({ cohortId: 'cohort:missing' })] },
        after: { complete: true, events: [] },
      }),
    ).toThrow(/invalid_input/);

    expect(() =>
      run({
        cohorts: [cohort()],
        before: { complete: true, events: [event({ conditionId: 'cv:other' })] },
        after: { complete: true, events: [] },
      }),
    ).toThrow(/invalid_input/);

    expect(() =>
      run({
        cohorts: [cohort()],
        before: { complete: true, events: [event({ location: loc(1, '/abs/path.ts') })] },
        after: { complete: true, events: [] },
      }),
    ).toThrow(/invalid_input/);

    expect(() =>
      run({
        cohorts: [cohort()],
        before: {
          complete: true,
          events: [event({ siteId: 'a', order: 0 }), event({ siteId: 'b', order: 0 })],
        },
        after: { complete: true, events: [] },
      }),
    ).toThrow(/invalid_input/);
  });

  it('enforces cohort and event bounds', () => {
    const tooManyCohorts = Array.from({ length: 201 }, (_, i) =>
      cohort({ cohortId: `c:${i}`, conditionId: `cv:${i}`, waiterIds: ['w1'] }),
    );
    expect(() =>
      run({
        cohorts: tooManyCohorts,
        before: { complete: true, events: [] },
        after: { complete: true, events: [] },
      }),
    ).toThrow(/invalid_input/);
  });
});
