import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  reviewBackupReplicaLagObjective,
  type BackupReplicaLagObjectiveInput,
  type BackupReplicaLagObjectiveReport,
} from '../src/backup-replica-lag-objective.js';

type Witness = [string, string];
type CorpusCase = BackupReplicaLagObjectiveInput & {
  id: string;
  expected: { scopeId: string; destinationId: string; status: string }[];
  defectWitnesses: Witness[];
};
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/backup-replica-lag-objective-v1/corpus.json',
    import.meta.url,
  ),
);
const witnessKey = ([scopeId, destinationId]: Witness) => JSON.stringify([scopeId, destinationId]);
function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index >= 0) {
      remaining.splice(index, 1);
      truePositives++;
    }
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: truePositives / (truePositives + falsePositives) || (actual.length ? 0 : null),
    recall: truePositives / (truePositives + misses) || (expected.length ? 0 : null),
  };
}
const breaches = (report: BackupReplicaLagObjectiveReport) =>
  report.assessments
    .filter((item) => item.status === 'breach')
    .map((item) => witnessKey([item.scopeId, item.destinationId]));

describe('backup replica lag objective corpus v1', () => {
  it('replays independent clean and defect labels and scores exact breach witnesses', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases).toHaveLength(9);
    const clean: string[] = [];
    const defects: string[] = [];
    const observed: string[] = [];
    let unknown = 0;
    for (const item of corpus.cases) {
      const report = reviewBackupReplicaLagObjective(item);
      expect(
        report.assessments.map(({ scopeId, destinationId, status }) => ({
          scopeId,
          destinationId,
          status,
        })),
        item.id,
      ).toEqual(item.expected);
      const got = breaches(report);
      expect(got, item.id).toEqual(item.defectWitnesses.map(witnessKey));
      if (item.defectWitnesses.length) defects.push(...item.defectWitnesses.map(witnessKey));
      clean.push(
        ...item.expected
          .filter((x) => x.status !== 'unknown' && x.status !== 'breach')
          .map((x) => witnessKey([x.scopeId, x.destinationId])),
      );
      observed.push(...got);
      unknown += report.assessments.filter((x) => x.status === 'unknown').length;
    }
    expect(score(defects, observed)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(clean).toHaveLength(7);
    expect(unknown).toBe(1);
    expect(score(defects, [witnessKey(['db', 'wrong-destination']), ...observed.slice(1)])).toEqual(
      { truePositives: 1, falsePositives: 1, misses: 1, precision: 0.5, recall: 0.5 },
    );
  });

  it('deduplicates exact transfer observations, ignores later snapshots, and preserves pending state', () => {
    const input: BackupReplicaLagObjectiveInput = {
      inventoryComplete: true,
      requiredScopeIds: ['db'],
      requiredDestinationIds: ['vault'],
      evaluatedAt: '2025-01-10T12:00:00Z',
      maxAgeMs: 1000,
      observations: [
        {
          transferId: 'old',
          scopeId: 'db',
          destinationId: 'vault',
          snapshotAt: '2025-01-10T11:00:00Z',
          completedAt: '2025-01-10T11:01:00Z',
        },
        {
          transferId: 'old',
          scopeId: 'db',
          destinationId: 'vault',
          snapshotAt: '2025-01-10T11:00:00Z',
          completedAt: '2025-01-10T11:01:00Z',
        },
        {
          transferId: 'later',
          scopeId: 'db',
          destinationId: 'vault',
          snapshotAt: '2025-01-10T11:30:00Z',
          completedAt: '2025-01-10T13:00:00Z',
        },
      ],
    };
    expect(reviewBackupReplicaLagObjective(input).assessments[0]).toMatchObject({
      status: 'breach',
      pendingTransferIds: ['later'],
    });
    expect(() =>
      reviewBackupReplicaLagObjective({
        ...input,
        observations: [
          ...input.observations,
          { ...input.observations[0]!, completedAt: '2025-01-10T11:02:00Z' },
        ],
      }),
    ).toThrow(/^invalid normalized input$/);
  });
});
