import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareRetryBackoffCapReachability,
  type RetryBackoffCapDiagnostic,
  type RetryBackoffCapInconclusiveReason,
  type RetryBackoffCapJitter,
} from '../src/retry-backoff-cap-reachability.js';

interface Timing {
  initialDelay: number;
  maxDelay: number;
  maxAttempts: number;
  multiplier: number;
  jitter?: RetryBackoffCapJitter;
  defaultsResolved?: boolean;
}

interface RevisionPair {
  id: string;
  identity: string;
  before: Timing;
  after: Timing;
}

type Loss = Extract<RetryBackoffCapDiagnostic, { code: 'cap-became-unreachable' }>;
interface ScoredCase extends RevisionPair {
  beforeDelays: number[];
  afterDelays: number[];
  expected: Pick<
    Loss,
    | 'code'
    | 'identity'
    | 'beforeFirstCappedRetryIndex'
    | 'beforeLastActualDelay'
    | 'afterStatus'
    | 'afterLastActualDelay'
  >[];
}

interface UnsupportedCase extends RevisionPair {
  reason: RetryBackoffCapInconclusiveReason;
}

const corpusPath = new URL(
  '../../../fixtures/evaluation/backoff-cap-transition-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: ScoredCase[];
  unsupported: UnsupportedCase[];
};
const evidence = { evidenceLevel: 'static_tool', validatorVersion: '1.0.0' } as const;

function inputFor(item: RevisionPair) {
  const policy = (revision: string, line: number, timing: Timing) => ({
    identity: item.identity,
    source: { repository: 'kite-post', revision, path: 'config/retries.json', line },
    defaultsResolved: true,
    strategy: 'exponential',
    unit: 'ms',
    jitter: 'none' as const,
    ...timing,
  });
  return {
    before: { complete: true, policies: [policy(`${item.id}-base`, 12, item.before)] },
    after: { complete: true, policies: [policy(`${item.id}-head`, 15, item.after)] },
  };
}

// Enumerate the waits before attempts 2..N. All v1 products are small and exactly representable.
function schedule({ maxAttempts, initialDelay, multiplier, maxDelay }: Timing) {
  expect(maxAttempts).toBeGreaterThanOrEqual(1);
  expect(maxAttempts).toBeLessThanOrEqual(6);
  const delays: number[] = [];
  let delay = initialDelay;
  for (let attempt = 2; attempt <= maxAttempts; attempt++) {
    delays.push(delay);
    delay = Math.min(maxDelay, delay * multiplier);
  }
  return delays;
}

function expectedLosses(item: ScoredCase) {
  const before = schedule(item.before);
  const after = schedule(item.after);
  expect(before, item.id).toEqual(item.beforeDelays);
  expect(after, item.id).toEqual(item.afterDelays);
  const firstCap = before.indexOf(item.before.maxDelay);
  if (firstCap < 0 || after.includes(item.after.maxDelay)) return [];
  return [
    {
      code: 'cap-became-unreachable',
      identity: item.identity,
      beforeFirstCappedRetryIndex: firstCap + 1,
      beforeLastActualDelay: before.at(-1),
      afterStatus: after.length ? 'unreachable' : 'no-retries',
      ...(after.length ? { afterLastActualDelay: after.at(-1) } : {}),
    },
  ];
}

interface Observation {
  caseId: string;
  diagnostic: RetryBackoffCapDiagnostic;
}

function replay() {
  const expected: Observation[] = [];
  const actual: Observation[] = [];
  for (const item of corpus.cases) {
    expect(item.expected, item.id).toStrictEqual(expectedLosses(item));
    const input = inputFor(item);
    for (const label of item.expected) {
      expected.push({
        caseId: item.id,
        diagnostic: {
          ...label,
          ...evidence,
          unit: 'ms',
          beforeSource: input.before.policies[0]!.source,
          afterSource: input.after.policies[0]!.source,
          beforeMaxAttempts: item.before.maxAttempts,
          afterMaxAttempts: item.after.maxAttempts,
          beforeMaxDelay: item.before.maxDelay,
          afterMaxDelay: item.after.maxDelay,
        },
      });
    }
    const result = compareRetryBackoffCapReachability(input);
    expect(result, item.id).toMatchObject(evidence);
    if (item.expected.length === 0) expect(result.diagnostics, item.id).toEqual([]);
    for (const diagnostic of result.diagnostics) {
      expect(diagnostic.code, item.id).toBe('cap-became-unreachable');
      actual.push({ caseId: item.id, diagnostic });
    }
  }
  return { expected, actual };
}

function score(expected: Observation[], actual: Observation[]) {
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('backoff cap transition corpus v1', () => {
  it('scores exact diagnostic matches against independently checked schedules', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'one-attempt-short',
      'exact-last-retry',
      'reachability-restored',
      'already-short',
      'slower-growth',
      'faster-growth',
      'constant-below-cap',
      'immediate-cap-lost',
      'immediate-cap-kept',
      'retries-disabled',
      'already-disabled',
    ]);
    const { expected, actual } = replay();
    const metrics = score(expected, actual);
    console.info('Backoff cap transition scores', metrics);
    expect(metrics).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts one wrong expected identity as both an extra and a miss', () => {
    const { expected, actual } = replay();
    const changed = structuredClone(expected);
    changed[0]!.diagnostic = { ...changed[0]!.diagnostic, identity: 'other-delivery' };
    expect(score(changed, actual)).toEqual({
      truePositives: 4,
      falsePositives: 1,
      misses: 1,
      precision: 0.8,
      recall: 0.8,
    });
  });

  it('consumes each occurrence only once', () => {
    const { expected, actual } = replay();
    expect(score(expected, [...actual, actual[0]!])).toMatchObject({
      falsePositives: 1,
      misses: 0,
    });
    expect(score([...expected, expected[0]!], actual)).toMatchObject({
      falsePositives: 0,
      misses: 1,
    });
  });

  it('checks unsupported comparisons separately from clean cases and losses', () => {
    expect(corpus.unsupported.map(({ id }) => id)).toEqual(['full-jitter', 'unresolved-defaults']);
    for (const item of corpus.unsupported) {
      expect(compareRetryBackoffCapReachability(inputFor(item)), item.id).toStrictEqual({
        ...evidence,
        diagnostics: [
          { ...evidence, code: 'inconclusive', identity: item.identity, reason: item.reason },
        ],
      });
    }
  });
});
