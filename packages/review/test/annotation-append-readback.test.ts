import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunAnnotation,
  type CheckRunRecord,
} from '../src/check-run.js';
import {
  reconcileAnnotationAppendReadback,
  type AnnotationAppendIntent,
  type AnnotationInventory,
} from '../src/annotation-append-readback.js';

const runId = '0123456789abcdef0123456789abcdef';
const headSha = 'a'.repeat(40);
const otherHeadSha = 'b'.repeat(40);
const otherRunId = 'fedcba9876543210fedcba9876543210';
const externalId = `run:${runId}`;
const checkRunId = 42;
const detailsUrl = `https://app.example.test/dashboard/runs/${runId}`;

function makeAnnotation(
  index: number,
  overrides?: Partial<CheckRunAnnotation>,
): CheckRunAnnotation {
  return {
    path: `src/file-${index}.ts`,
    start_line: index + 1,
    end_line: index + 1,
    annotation_level: index % 3 === 0 ? 'failure' : index % 3 === 1 ? 'warning' : 'notice',
    message: `Finding ${index + 1}`,
    ...overrides,
  };
}

function makeAnnotations(count: number): CheckRunAnnotation[] {
  return Array.from({ length: count }, (_, index) => makeAnnotation(index));
}

function makeCheck(overrides?: Partial<CheckRunRecord>): CheckRunRecord {
  return {
    id: checkRunId,
    name: AGGREGATE_CHECK_NAME,
    headSha,
    externalId,
    status: 'in_progress',
    conclusion: null,
    detailsUrl,
    ...overrides,
  };
}

function makeIntent(
  annotations: readonly CheckRunAnnotation[],
  overrides?: Partial<AnnotationAppendIntent>,
): AnnotationAppendIntent {
  return Object.freeze({
    runId,
    headSha,
    checkRunId,
    name: AGGREGATE_CHECK_NAME,
    externalId,
    annotations: Object.freeze(annotations.map((entry) => Object.freeze({ ...entry }))),
    ...overrides,
  });
}

function makeInventory(
  annotations: readonly CheckRunAnnotation[],
  overrides?: Partial<AnnotationInventory>,
): AnnotationInventory {
  return {
    complete: true,
    checkRunId,
    headSha,
    annotations,
    ...overrides,
  };
}

function reverseCopy<T>(items: readonly T[]): T[] {
  return [...items].reverse();
}

describe('reconcileAnnotationAppendReadback', () => {
  it('returns append_present when 51 intended entries are exactly accounted for', () => {
    const prior = [makeAnnotation(500, { path: 'src/prior.ts', message: 'Prior note' })];
    const intended = makeAnnotations(51);
    const readback = [...prior, ...intended];

    const result = reconcileAnnotationAppendReadback({
      intent: makeIntent(intended),
      check: makeCheck(),
      prior: makeInventory(prior),
      readback: makeInventory(readback),
    });

    expect(result).toEqual({
      status: 'append_present',
      reason: 'exact_inventory_match',
      runId,
      headSha,
      checkRunId,
      externalId,
      priorCount: 1,
      intentCount: 51,
      expectedCount: 52,
      observedCount: 52,
      missingCount: 0,
      extraCount: 0,
    });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('returns append_present when 101 intended entries are exactly accounted for in reordered order', () => {
    const prior = [makeAnnotation(900), makeAnnotation(901)];
    const intended = makeAnnotations(101);
    const readback = reverseCopy([...intended, ...prior]);

    const result = reconcileAnnotationAppendReadback({
      intent: makeIntent(intended),
      check: makeCheck(),
      prior: makeInventory(prior, { expectedCount: 2 }),
      readback: makeInventory(readback, { expectedCount: 103 }),
    });

    expect(result.status).toBe('append_present');
    expect(result.reason).toBe('exact_inventory_match');
    expect(result.expectedCount).toBe(103);
    expect(result.observedCount).toBe(103);
    expect(result.missingCount).toBe(0);
    expect(result.extraCount).toBe(0);
  });

  it('preserves multiplicity for identical diagnostics', () => {
    const dup = makeAnnotation(10, {
      path: 'src/shared.ts',
      start_line: 12,
      end_line: 12,
      annotation_level: 'warning',
      message: 'Repeated finding',
    });
    const other = makeAnnotation(11);

    const exact = reconcileAnnotationAppendReadback({
      intent: makeIntent([dup, dup, other]),
      check: makeCheck(),
      prior: makeInventory([dup]),
      readback: makeInventory([other, dup, dup, dup]),
    });
    expect(exact.status).toBe('append_present');
    expect(exact.expectedCount).toBe(4);
    expect(exact.observedCount).toBe(4);

    const missingOneDuplicate = reconcileAnnotationAppendReadback({
      intent: makeIntent([dup, dup, other]),
      check: makeCheck(),
      prior: makeInventory([dup]),
      readback: makeInventory([other, dup, dup]),
    });
    expect(missingOneDuplicate.status).toBe('unresolved');
    expect(missingOneDuplicate.reason).toBe('partial_batch');
    expect(missingOneDuplicate.missingCount).toBe(1);
    expect(missingOneDuplicate.extraCount).toBe(0);

    const extraDuplicate = reconcileAnnotationAppendReadback({
      intent: makeIntent([dup, dup, other]),
      check: makeCheck(),
      prior: makeInventory([dup]),
      readback: makeInventory([other, dup, dup, dup, dup]),
    });
    expect(extraDuplicate.status).toBe('unresolved');
    expect(extraDuplicate.reason).toBe('conflicting_extras');
    expect(extraDuplicate.missingCount).toBe(0);
    expect(extraDuplicate.extraCount).toBe(1);
  });

  it('returns unresolved when a message changes at unchanged count', () => {
    const prior = [makeAnnotation(0)];
    const intended = makeAnnotations(51).slice(1);
    const altered = [...prior, ...intended].map((entry, idx) =>
      idx === 25 ? { ...entry, message: `${entry.message} (altered)` } : entry,
    );

    const result = reconcileAnnotationAppendReadback({
      intent: makeIntent(intended),
      check: makeCheck(),
      prior: makeInventory(prior),
      readback: makeInventory(altered),
    });

    expect(result.status).toBe('unresolved');
    expect(result.reason).toBe('conflicting_extras');
    expect(result.expectedCount).toBe(51);
    expect(result.observedCount).toBe(51);
    expect(result.missingCount).toBe(1);
    expect(result.extraCount).toBe(1);
  });

  it('returns unresolved when any other annotation field differs at unchanged count', () => {
    const base = makeAnnotation(1);
    const variants: Partial<CheckRunAnnotation>[] = [
      { path: 'src/other.ts' },
      { start_line: 3, end_line: 3 },
      { end_line: 5 },
      { annotation_level: 'notice' },
    ];

    for (const override of variants) {
      const result = reconcileAnnotationAppendReadback({
        intent: makeIntent([base]),
        check: makeCheck(),
        prior: makeInventory([]),
        readback: makeInventory([{ ...base, ...override }]),
      });

      expect(result.status).toBe('unresolved');
      expect(result.missingCount).toBe(1);
      expect(result.extraCount).toBe(1);
    }
  });

  it('returns unresolved for partial batches of 51 and 101 entries', () => {
    const intended51 = makeAnnotations(51);
    const partial51 = reconcileAnnotationAppendReadback({
      intent: makeIntent(intended51),
      check: makeCheck(),
      prior: makeInventory([]),
      readback: makeInventory(intended51.slice(0, 50)),
    });
    expect(partial51.status).toBe('unresolved');
    expect(partial51.reason).toBe('partial_batch');
    expect(partial51.missingCount).toBe(1);
    expect(partial51.extraCount).toBe(0);

    const intended101 = makeAnnotations(101);
    const partial101 = reconcileAnnotationAppendReadback({
      intent: makeIntent(intended101),
      check: makeCheck(),
      prior: makeInventory([]),
      readback: makeInventory(intended101.slice(0, 100)),
    });
    expect(partial101.status).toBe('unresolved');
    expect(partial101.reason).toBe('partial_batch');
    expect(partial101.missingCount).toBe(1);
    expect(partial101.extraCount).toBe(0);
  });

  it('returns unresolved and never infers absence when only prior inventory is observed', () => {
    const prior = [makeAnnotation(0)];
    const intended = [makeAnnotation(1), makeAnnotation(2)];

    const result = reconcileAnnotationAppendReadback({
      intent: makeIntent(intended),
      check: makeCheck(),
      prior: makeInventory(prior),
      readback: makeInventory(prior),
    });

    expect(result.status).toBe('unresolved');
    expect(result.reason).toBe('inventory_mismatch');
    expect(result.missingCount).toBe(2);
    expect(result.extraCount).toBe(0);
  });

  it('returns unresolved for conflicting extras alongside all expected entries', () => {
    const intended = makeAnnotations(3);
    const extra = makeAnnotation(99, { message: 'Unexpected extra' });

    const result = reconcileAnnotationAppendReadback({
      intent: makeIntent(intended),
      check: makeCheck(),
      prior: makeInventory([]),
      readback: makeInventory([...intended, extra]),
    });

    expect(result.status).toBe('unresolved');
    expect(result.reason).toBe('conflicting_extras');
    expect(result.missingCount).toBe(0);
    expect(result.extraCount).toBe(1);
  });

  it('returns unresolved when a prior entry is missing from the readback', () => {
    const prior = [makeAnnotation(0), makeAnnotation(1)];
    const intended = [makeAnnotation(2)];

    const result = reconcileAnnotationAppendReadback({
      intent: makeIntent(intended),
      check: makeCheck(),
      prior: makeInventory(prior),
      readback: makeInventory([prior[0]!, intended[0]!]),
    });

    expect(result.status).toBe('unresolved');
    expect(result.reason).toBe('inventory_mismatch');
    expect(result.missingCount).toBe(1);
    expect(result.extraCount).toBe(0);
  });

  it('returns unresolved for incomplete prior or readback reads and count mismatches', () => {
    const intended = [makeAnnotation(0)];

    expect(
      reconcileAnnotationAppendReadback({
        intent: makeIntent(intended),
        check: makeCheck(),
        prior: makeInventory([], { complete: false }),
        readback: makeInventory(intended),
      }),
    ).toMatchObject({ status: 'unresolved', reason: 'incomplete_read' });

    expect(
      reconcileAnnotationAppendReadback({
        intent: makeIntent(intended),
        check: makeCheck(),
        prior: makeInventory([]),
        readback: makeInventory(intended, { complete: false }),
      }),
    ).toMatchObject({ status: 'unresolved', reason: 'incomplete_read' });

    expect(
      reconcileAnnotationAppendReadback({
        intent: makeIntent(intended),
        check: makeCheck(),
        prior: makeInventory([], { expectedCount: 1 }),
        readback: makeInventory(intended),
      }),
    ).toMatchObject({ status: 'unresolved', reason: 'incomplete_read' });

    expect(
      reconcileAnnotationAppendReadback({
        intent: makeIntent(intended),
        check: makeCheck(),
        prior: makeInventory([]),
        readback: makeInventory(intended, { expectedCount: 2 }),
      }),
    ).toMatchObject({ status: 'unresolved', reason: 'incomplete_read' });
  });

  it('returns unresolved for ambiguous check or inventory identity', () => {
    const intended = [makeAnnotation(0)];
    const cases: Array<{
      label: string;
      check?: CheckRunRecord;
      prior?: AnnotationInventory;
      readback?: AnnotationInventory;
    }> = [
      { label: 'wrong check id', check: makeCheck({ id: 99 }) },
      { label: 'wrong check name', check: makeCheck({ name: 'Other Check' }) },
      { label: 'wrong check headSha', check: makeCheck({ headSha: otherHeadSha }) },
      { label: 'wrong check externalId', check: makeCheck({ externalId: `run:${otherRunId}` }) },
      {
        label: 'wrong check detailsUrl run',
        check: makeCheck({ detailsUrl: `https://app.example.test/dashboard/runs/${otherRunId}` }),
      },
      { label: 'queued check status', check: makeCheck({ status: 'queued' }) },
      {
        label: 'completed check status',
        check: makeCheck({ status: 'completed', conclusion: 'failure' }),
      },
      { label: 'in_progress with conclusion', check: makeCheck({ conclusion: 'success' }) },
      { label: 'prior checkRunId mismatch', prior: makeInventory([], { checkRunId: 77 }) },
      { label: 'prior headSha mismatch', prior: makeInventory([], { headSha: otherHeadSha }) },
      {
        label: 'readback checkRunId mismatch',
        readback: makeInventory(intended, { checkRunId: 77 }),
      },
      {
        label: 'readback headSha mismatch',
        readback: makeInventory(intended, { headSha: otherHeadSha }),
      },
      {
        label: 'readback optional runId mismatch',
        readback: makeInventory(intended, { runId: otherRunId }),
      },
      {
        label: 'readback optional externalId mismatch',
        readback: makeInventory(intended, { externalId: `run:${otherRunId}` }),
      },
      {
        label: 'readback optional name mismatch',
        readback: makeInventory(intended, { name: 'Other Check' }),
      },
    ];

    for (const testCase of cases) {
      const result = reconcileAnnotationAppendReadback({
        intent: makeIntent(intended),
        check: testCase.check ?? makeCheck(),
        prior: testCase.prior ?? makeInventory([]),
        readback: testCase.readback ?? makeInventory(intended),
      });
      expect(result.status, testCase.label).toBe('unresolved');
      expect(result.reason, testCase.label).toBe('ambiguous_identity');
    }
  });

  it('returns unresolved for invalid intent or malformed annotation entries without throwing', () => {
    const valid = makeAnnotation(0);

    expect(
      reconcileAnnotationAppendReadback({
        intent: makeIntent([]),
        check: makeCheck(),
        prior: makeInventory([]),
        readback: makeInventory([]),
      }),
    ).toMatchObject({ status: 'unresolved', reason: 'invalid_intent' });

    expect(
      reconcileAnnotationAppendReadback({
        intent: makeIntent([valid], { externalId: `run:${otherRunId}` }),
        check: makeCheck(),
        prior: makeInventory([]),
        readback: makeInventory([valid]),
      }),
    ).toMatchObject({ status: 'unresolved', reason: 'invalid_intent' });

    expect(
      reconcileAnnotationAppendReadback({
        intent: makeIntent([valid]),
        check: makeCheck(),
        prior: makeInventory([]),
        readback: makeInventory([{ ...valid, end_line: 0 }]),
      }),
    ).toMatchObject({ status: 'unresolved', reason: 'invalid_annotation' });

    expect(
      reconcileAnnotationAppendReadback({
        intent: makeIntent([valid]),
        check: makeCheck(),
        prior: makeInventory([]),
        readback: makeInventory([{ ...valid, start_line: 5, end_line: 4 }]),
      }),
    ).toMatchObject({ status: 'unresolved', reason: 'invalid_annotation' });

    const throwing = {} as CheckRunAnnotation;
    Object.defineProperty(throwing, 'message', {
      get() {
        throw new Error('boom');
      },
    });
    expect(
      reconcileAnnotationAppendReadback({
        intent: makeIntent([valid]),
        check: makeCheck(),
        prior: makeInventory([]),
        readback: makeInventory([throwing]),
      }),
    ).toMatchObject({ status: 'unresolved', reason: 'invalid_annotation' });
  });

  it('does not mutate caller inputs', () => {
    const prior = [makeAnnotation(0)];
    const intended = makeAnnotations(3).slice(1);
    const readback = reverseCopy([...prior, ...intended]);
    const priorSnapshot = structuredClone(prior);
    const intendedSnapshot = structuredClone(intended);
    const readbackSnapshot = structuredClone(readback);

    reconcileAnnotationAppendReadback({
      intent: makeIntent(intended),
      check: makeCheck(),
      prior: makeInventory(prior),
      readback: makeInventory(readback),
    });

    expect(prior).toEqual(priorSnapshot);
    expect(intended).toEqual(intendedSnapshot);
    expect(readback).toEqual(readbackSnapshot);
  });
});
