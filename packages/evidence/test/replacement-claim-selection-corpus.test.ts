import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  reviewVeleroClaimReplacement,
  type VeleroClaimReplacement,
  type VeleroClaimReplacementInput,
} from '../src/velero-claim-replacement.js';

type CorpusCase = {
  id: string;
  input: VeleroClaimReplacementInput;
  expected: VeleroClaimReplacement[];
};
type Label = { caseId: string; replacement: VeleroClaimReplacement };

const corpusPath = new URL(
  '../../../fixtures/evaluation/replacement-claim-selection-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

function score(expected: Label[], actual: Label[]) {
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index !== -1) remaining.splice(index, 1);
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

function oldOnly({ replacement }: Label) {
  return (
    replacement.status === 'unknown' &&
    replacement.currentCoverage?.uncertaintyReasons.length === 1 &&
    replacement.currentCoverage.uncertaintyReasons[0] === 'volume-identity-mismatch' &&
    replacement.staleClaimReferences.some(
      (ref) => ref.kind === 'schedule' && ref.state === 'enabled' && ref.selection === 'included',
    )
  );
}

function definiteGap({ replacement }: Label) {
  return ['excluded', 'absent', 'disabled-only'].includes(replacement.status);
}

describe('Velero replacement claim selection corpus v1', () => {
  const replays = corpus.cases.map(({ id, input, expected }) => ({
    id,
    expected,
    report: reviewVeleroClaimReplacement(input),
  }));
  const expected = replays.flatMap(({ id, expected }) =>
    expected.map((replacement) => ({ caseId: id, replacement })),
  );
  const actual = replays.flatMap(({ id, report }) =>
    report.replacements.map((replacement) => ({ caseId: id, replacement })),
  );

  it('pins the version, case IDs and replacement outcomes', () => {
    expect(corpus.version).toBe(1);
    const outcomes = replays.map(({ id, expected }) => [
      id,
      ...expected.map((item) => item.status),
    ]);
    expect(outcomes.sort()).toEqual([
      ['both-claims-covered', 'covered'],
      ['conflicting-declarations', 'unknown'],
      ['namespace-isolation', 'unknown', 'covered'],
      ['replacement-absent', 'absent'],
      ['replacement-excluded', 'excluded'],
      ['retained-old-only', 'unknown'],
    ]);
  });

  it.each(replays)('matches the complete report for $id', ({ expected, report }) => {
    expect(report).toStrictEqual({
      checkerVersion: '1.0.0',
      evidenceLevel: 'model_inferred',
      baselineInventoryComplete: true,
      currentInventoryComplete: true,
      replacements: expected,
      limitations: [
        'Claim replacement compares caller-normalized configuration declarations and does not prove that backups ran or contain either claim’s data.',
        'Workload, volume, claim, schedule, source, and completeness identities are caller supplied and are not authenticated here.',
        'Unknown, disabled, or incomplete coverage remains configuration uncertainty; no restore, data-loss, or recoverability conclusion is made.',
      ],
    });
  });

  it('scores old-only selections separately from definite gaps', () => {
    const stale = score(expected.filter(oldOnly), actual.filter(oldOnly));
    const gaps = score(expected.filter(definiteGap), actual.filter(definiteGap));
    console.info('Replacement claim selection v1', { stale, gaps });
    for (const result of [stale, gaps]) {
      expect(result).toEqual({
        truePositives: 2,
        falsePositives: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
    }
  });

  it.each([
    { id: 'retained-old-only', positive: oldOnly },
    { id: 'replacement-excluded', positive: definiteGap },
  ])('counts a changed witness in $id as one miss and one extra', ({ id, positive }) => {
    const changed = expected.filter(positive).map((label) => {
      if (label.caseId !== id) return label;
      const { replacement } = label;
      const staleClaimReferences = replacement.staleClaimReferences.map((ref, index) =>
        index === 0 ? { ...ref, source: { ...ref.source, line: 99 } } : ref,
      );
      return {
        ...label,
        replacement: { ...replacement, staleClaimReferences },
      };
    });
    expect(score(changed, actual.filter(positive))).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('cannot use a duplicate observation to satisfy another PR', () => {
    const labels = expected.filter(oldOnly);
    const first = actual.find((label) => label.caseId === 'retained-old-only')!;
    expect(score(labels, [first, first])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
