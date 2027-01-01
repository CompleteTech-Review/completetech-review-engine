import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { reviewQueueRetentionDrainFit } from '../src/queue-retention-drain-fit.js';

type DrainLabels = {
  code: string;
  projectedDrainMilliseconds?: string;
  remainingLifetimeMilliseconds?: string;
  shortfallMilliseconds?: string;
};
type QueueInput = {
  snapshot: {
    retentionMilliseconds: number;
    oldestAge: { kind: string; milliseconds?: number };
    backlogMessages: number;
  };
  capacity: { netDrainThroughput: { kind: string; messagesPerSecond?: number } };
};
type CorpusCase = {
  id: string;
  queue: { scope: string; name: string };
  input: QueueInput;
  expected: DrainLabels;
  unresolved?: boolean;
  correctedRate?: number;
  correctedExpected?: DrainLabels;
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/queue-drain-rounding-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const labelKey = (queue: CorpusCase['queue'], labels: DrainLabels) =>
  JSON.stringify({ queue, ...labels });

function score(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const label of actual) {
    const index = unmatched.indexOf(label);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + misses),
  };
}

describe('queue drain rounding corpus v1', () => {
  it('matches exact queue and budget labels, checks integer boundaries, and replays a corrected rate', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'age-missing',
        'empty-queue',
        'exact-fit',
        'large-safe-input-bigint-intermediate',
        'oldest-message-already-expired',
        'partial-second-one-millisecond-shortfall',
        'throughput-missing',
      ].sort(),
    );

    const expectedLabels: string[] = [];
    const observedLabels: string[] = [];
    let unresolvedCases = 0;
    for (const item of corpus.cases) {
      const report = reviewQueueRetentionDrainFit(item.input);
      expect(report.queue, item.id).toEqual(item.queue);
      expect(report.evidenceLevel, item.id).toBe('model_inferred');
      const actual: DrainLabels = {
        code: report.code,
        ...(report.projectedDrainMilliseconds === undefined
          ? {}
          : { projectedDrainMilliseconds: report.projectedDrainMilliseconds }),
        ...(report.remainingLifetimeMilliseconds === undefined
          ? {}
          : { remainingLifetimeMilliseconds: report.remainingLifetimeMilliseconds }),
        ...(report.shortfallMilliseconds === undefined
          ? {}
          : { shortfallMilliseconds: report.shortfallMilliseconds }),
      };
      expect(actual, item.id).toEqual(item.expected);

      if (item.unresolved) {
        unresolvedCases++;
        continue;
      }
      expectedLabels.push(labelKey(item.queue, item.expected));
      observedLabels.push(labelKey(item.queue, actual));

      if (item.expected.projectedDrainMilliseconds !== undefined) {
        const backlog = BigInt(item.input.snapshot.backlogMessages);
        const rate = BigInt(item.input.capacity.netDrainThroughput.messagesPerSecond!);
        const remaining = BigInt(
          item.input.snapshot.retentionMilliseconds - item.input.snapshot.oldestAge.milliseconds!,
        );
        const projected = BigInt(item.expected.projectedDrainMilliseconds);
        expect((projected - 1n) * rate < backlog * 1000n, item.id).toBe(true);
        expect(projected * rate >= backlog * 1000n, item.id).toBe(true);
        expect(
          item.expected.code === 'projected-shortfall'
            ? projected > remaining
            : projected <= remaining,
          item.id,
        ).toBe(true);
        expect(BigInt(item.expected.shortfallMilliseconds!), item.id).toBe(
          projected > remaining ? projected - remaining : 0n,
        );
        if (item.id === 'large-safe-input-bigint-intermediate') {
          expect(backlog * 1000n).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER));
        }
      }

      if (item.correctedRate !== undefined) {
        const corrected = reviewQueueRetentionDrainFit({
          ...item.input,
          capacity: {
            ...item.input.capacity,
            netDrainThroughput: { kind: 'known', messagesPerSecond: item.correctedRate },
          },
        });
        expect(
          {
            code: corrected.code,
            projectedDrainMilliseconds: corrected.projectedDrainMilliseconds,
            remainingLifetimeMilliseconds: corrected.remainingLifetimeMilliseconds,
            shortfallMilliseconds: corrected.shortfallMilliseconds,
          },
          item.id,
        ).toEqual(item.correctedExpected);
        expect(corrected.shortfallMilliseconds, item.id).toBe('0');
      }
    }

    const metrics = score(expectedLabels, observedLabels);
    console.info('Queue drain rounding exact-label scores', { ...metrics, unresolvedCases });
    expect(metrics).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unresolvedCases).toBe(4);
  });
});
