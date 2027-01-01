import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationPartitionRouting,
  type MigrationPartitionRoutingDiagnostic,
  type MigrationPartitionRoutingInconclusive,
  type MigrationPartitionRoutingInput,
  type MigrationRoutingPartition,
} from '../src/migration-partition-routing.js';

type CorpusCase = {
  id: string;
  label: 'defect' | 'clean';
  input: MigrationPartitionRoutingInput;
  expected: {
    provenance: {
      validatorVersion: '1.0.0';
      maxEvidenceLevel: 'static_tool';
    };
    diagnostics: MigrationPartitionRoutingDiagnostic[];
    inconclusive: MigrationPartitionRoutingInconclusive[];
  };
};

type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/partition-boundary-shifts-v1/corpus.json', import.meta.url),
);

const diagnosticKey = (diagnostic: MigrationPartitionRoutingDiagnostic): string => {
  if (diagnostic.code === 'partition-reassigned') {
    return JSON.stringify([
      diagnostic.code,
      diagnostic.schema,
      diagnostic.table,
      diagnostic.partitionKey,
      diagnostic.interval,
      diagnostic.previousChild,
      diagnostic.nextChild,
      diagnostic.sources,
    ]);
  }
  if (diagnostic.code === 'partition-gap') {
    return JSON.stringify([
      diagnostic.code,
      diagnostic.schema,
      diagnostic.table,
      diagnostic.partitionKey,
      diagnostic.interval,
      diagnostic.previousChild,
      diagnostic.sources,
    ]);
  }
  return JSON.stringify([
    diagnostic.code,
    diagnostic.schema,
    diagnostic.table,
    diagnostic.partitionKey,
    diagnostic.interval,
    diagnostic.nextChild,
    diagnostic.sources,
  ]);
};

function coveredUnion(partitions: readonly MigrationRoutingPartition[]): [number, number][] {
  const ranges = partitions
    .map((partition): [number, number] => [partition.lowerInclusive!, partition.upperExclusive!])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const [lo, hi] of ranges) {
    const last = merged[merged.length - 1];
    if (last && last[1] >= lo) {
      last[1] = Math.max(last[1], hi);
    } else {
      merged.push([lo, hi]);
    }
  }
  return merged;
}

function scoreByPr(
  expectedByPr: ReadonlyMap<string, readonly string[]>,
  actualByPr: ReadonlyMap<string, readonly string[]>,
): Score {
  const prIds = new Set([...expectedByPr.keys(), ...actualByPr.keys()]);
  let truePositives = 0;
  let falsePositives = 0;
  let misses = 0;

  for (const prId of prIds) {
    const remaining = [...(expectedByPr.get(prId) ?? [])];
    const actual = actualByPr.get(prId) ?? [];
    for (const item of actual) {
      const index = remaining.indexOf(item);
      if (index < 0) {
        falsePositives++;
        continue;
      }
      truePositives++;
      remaining.splice(index, 1);
    }
    misses += remaining.length;
  }

  const totalActual = truePositives + falsePositives;
  const totalExpected = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: totalActual ? truePositives / totalActual : null,
    recall: totalExpected ? truePositives / totalExpected : null,
  };
}

describe('Partition boundary shifts corpus v1', () => {
  it('matches every hand-labeled result, verifies constant unions for shifts, and responds to injected errors', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };

    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(
      [
        'boundary-shift-left',
        'boundary-shift-right',
        'clean-reordered-partitions',
        'ordinary-partition-gap',
        'same-named-children-other-schema-control',
        'two-shifted-boundaries-same-table',
      ].sort(),
    );

    const expectedByPr = new Map<string, string[]>();
    const actualByPr = new Map<string, string[]>();

    for (const item of corpus.cases) {
      const result = compareMigrationPartitionRouting(item.input);
      expect(result, item.id).toEqual(item.expected);
      expectedByPr.set(item.id, item.expected.diagnostics.map(diagnosticKey));
      actualByPr.set(item.id, result.diagnostics.map(diagnosticKey));
    }

    for (const shiftId of [
      'boundary-shift-left',
      'boundary-shift-right',
      'two-shifted-boundaries-same-table',
    ]) {
      const shiftCase = corpus.cases.find((item) => item.id === shiftId)!;
      expect(coveredUnion(shiftCase.input.after.partitions), shiftId).toEqual(
        coveredUnion(shiftCase.input.before.partitions),
      );
      expect(
        shiftCase.expected.diagnostics.every((diag) => diag.code === 'partition-reassigned'),
        shiftId,
      ).toBe(true);
    }

    const gapCase = corpus.cases.find((item) => item.id === 'ordinary-partition-gap')!;
    expect(coveredUnion(gapCase.input.after.partitions)).not.toEqual(
      coveredUnion(gapCase.input.before.partitions),
    );
    expect(gapCase.expected.diagnostics).toEqual([
      expect.objectContaining({
        code: 'partition-gap',
        interval: { lowerInclusive: '8', upperExclusive: '10' },
        previousChild: { schema: 'app', table: 'orders_p1' },
      }),
    ]);

    const controlCase = corpus.cases.find(
      (item) => item.id === 'same-named-children-other-schema-control',
    )!;
    const seededCase = corpus.cases.find(
      (item) => item.id === 'two-shifted-boundaries-same-table',
    )!;
    expect(controlCase.label).toBe('clean');
    expect(controlCase.input.before.schema).not.toBe(seededCase.input.before.schema);
    expect(controlCase.input.before.table).toBe(seededCase.input.before.table);
    expect(controlCase.input.before.partitions.map((p) => p.child.table).sort()).toEqual(
      seededCase.input.before.partitions.map((p) => p.child.table).sort(),
    );
    expect(controlCase.expected.diagnostics).toEqual([]);

    const baselineScore = scoreByPr(expectedByPr, actualByPr);
    console.info('Partition boundary shifts exact PR scores', baselineScore);
    expect(baselineScore).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const withDuplicate = new Map([...actualByPr.entries()].map(([id, items]) => [id, [...items]]));
    const leftActual = withDuplicate.get('boundary-shift-left')!;
    leftActual.push(leftActual[0]!);
    expect(scoreByPr(expectedByPr, withDuplicate)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      misses: 0,
      precision: 5 / 6,
      recall: 1,
    });

    const withDropped = new Map([...actualByPr.entries()].map(([id, items]) => [id, [...items]]));
    const seededActual = withDropped.get('two-shifted-boundaries-same-table')!;
    seededActual.pop();
    expect(scoreByPr(expectedByPr, withDropped)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 4 / 5,
    });
  });
});
