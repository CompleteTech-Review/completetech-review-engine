import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateSpecTraceParameterizedInvariant } from '../src/spectrace-parameterized-invariants.js';

interface Corpus {
  readonly scope: {
    readonly tenantId: string;
    readonly installationId: number;
    readonly repositoryId: number;
    readonly headSha: string;
  };
  readonly invariants: readonly {
    readonly invariantId: string;
    readonly cases: readonly {
      readonly caseId: string;
      readonly classname: string;
      readonly name: string;
      readonly expectedPromotion: boolean;
    }[];
  }[];
  readonly replays: readonly {
    readonly id: string;
    readonly headSha: string;
    readonly shards: readonly string[];
    readonly expectedPromotions: readonly string[];
    readonly expectedStatuses?: Readonly<Record<string, string>>;
    readonly stale?: boolean;
  }[];
}

const corpus = JSON.parse(
  readFileSync(
    resolve(process.cwd(), '../../fixtures/evaluation/invariant-shard-corpus-v1/corpus.json'),
    'utf8',
  ),
) as Corpus;
const provenance = { toolName: 'vitest', toolVersion: '5.1', tier: 1 as const };
const key = (invariantId: string, caseId: string) => `${invariantId}/${caseId}`;

function evaluate(replay: Corpus['replays'][number], labeledCases = corpus.invariants) {
  const scope = { ...corpus.scope, headSha: replay.headSha };
  const reports = replay.shards.map((xml) => ({
    scope,
    report: normalizeJunit(Buffer.from(xml), provenance, []),
  }));
  return labeledCases.flatMap((invariant) => {
    const result = evaluateSpecTraceParameterizedInvariant({
      scope,
      invariantId: invariant.invariantId,
      finding: {
        invariantId: invariant.invariantId,
        headSha: replay.headSha,
        evidenceLevel: 'model_inferred' as const,
      },
      roster: invariant.cases.map(({ expectedPromotion: _label, ...item }) => ({
        ...item,
        invariantId: invariant.invariantId,
      })),
      reports,
      complete: true,
    });
    return result.cases
      .filter(
        (item) => result.finding.evidenceLevel === 'test_reproduced' && item.status === 'failed',
      )
      .map((item) => key(invariant.invariantId, item.caseId));
  });
}

describe('SpecTrace invariant shard corpus', () => {
  it('replays labeled cross-suite shards and measures promotion precision and recall one to one', () => {
    for (const replay of corpus.replays) {
      if (replay.stale) continue;
      const actual = evaluate(replay).sort();
      expect(actual, replay.id).toEqual([...replay.expectedPromotions].sort());
      if (replay.expectedStatuses) {
        const scope = { ...corpus.scope, headSha: replay.headSha };
        const reports = replay.shards.map((xml) => ({
          scope,
          report: normalizeJunit(Buffer.from(xml), provenance, []),
        }));
        for (const invariant of corpus.invariants) {
          const result = evaluateSpecTraceParameterizedInvariant({
            scope,
            invariantId: invariant.invariantId,
            finding: {
              invariantId: invariant.invariantId,
              headSha: replay.headSha,
              evidenceLevel: 'model_inferred',
            },
            roster: invariant.cases.map(({ expectedPromotion: _label, ...item }) => ({
              ...item,
              invariantId: invariant.invariantId,
            })),
            reports,
            complete: true,
          });
          for (const item of result.cases) {
            const expected = replay.expectedStatuses[key(invariant.invariantId, item.caseId)];
            if (expected)
              expect(item.status, `${replay.id}: ${key(invariant.invariantId, item.caseId)}`).toBe(
                expected,
              );
          }
        }
      }
    }

    const replay = corpus.replays.find((item) => item.id === 'split-shards')!;
    const truth = corpus.invariants
      .flatMap((invariant) =>
        invariant.cases
          .filter((item) => item.expectedPromotion)
          .map((item) => key(invariant.invariantId, item.caseId)),
      )
      .sort();
    const actual = evaluate(replay).sort();
    const truePositives = actual.filter((item) => truth.includes(item)).length;
    const falsePositives = actual.filter((item) => !truth.includes(item)).length;
    const falseNegatives = truth.filter((item) => !actual.includes(item)).length;
    expect({ truePositives, falsePositives, falseNegatives }).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
    });
    expect(truePositives / (truePositives + falsePositives)).toBe(1);
    expect(truePositives / (truePositives + falseNegatives)).toBe(1);

    const drifted = corpus.invariants.map((invariant, index) =>
      index === 0
        ? {
            ...invariant,
            cases: invariant.cases.map((item, itemIndex) =>
              itemIndex === 0 ? { ...item, expectedPromotion: false } : item,
            ),
          }
        : invariant,
    );
    const driftedTruth = drifted
      .flatMap((invariant) =>
        invariant.cases
          .filter((item) => item.expectedPromotion)
          .map((item) => key(invariant.invariantId, item.caseId)),
      )
      .sort();
    expect(actual).not.toEqual(driftedTruth);
  });

  it('keeps missing, skipped, duplicate, and contradictory observations distinct and rejects stale reports', () => {
    const overlap = corpus.replays.find((item) => item.id === 'overlapping-shard')!;
    const statuses: Record<string, string> = {};
    const scope = { ...corpus.scope, headSha: overlap.headSha };
    const reports = overlap.shards.map((xml) => ({
      scope,
      report: normalizeJunit(Buffer.from(xml), provenance, []),
    }));
    for (const invariant of corpus.invariants) {
      const result = evaluateSpecTraceParameterizedInvariant({
        scope,
        invariantId: invariant.invariantId,
        finding: {
          invariantId: invariant.invariantId,
          headSha: overlap.headSha,
          evidenceLevel: 'model_inferred',
        },
        roster: invariant.cases.map(({ expectedPromotion: _label, ...item }) => ({
          ...item,
          invariantId: invariant.invariantId,
        })),
        reports,
        complete: true,
      });
      for (const item of result.cases)
        statuses[key(invariant.invariantId, item.caseId)] = item.status;
    }
    expect(statuses).toMatchObject(overlap.expectedStatuses ?? {});

    const stale = corpus.replays.find((item) => item.stale)!;
    const mismatchedReports = stale.shards.map((xml) => ({
      scope: { ...corpus.scope, headSha: 'b'.repeat(40) },
      report: normalizeJunit(Buffer.from(xml), provenance, []),
    }));
    expect(() =>
      evaluateSpecTraceParameterizedInvariant({
        scope: { ...corpus.scope, headSha: stale.headSha },
        invariantId: corpus.invariants[0]!.invariantId,
        finding: {
          invariantId: corpus.invariants[0]!.invariantId,
          headSha: stale.headSha,
          evidenceLevel: 'model_inferred',
        },
        roster: corpus.invariants[0]!.cases.map(({ expectedPromotion: _label, ...item }) => ({
          ...item,
          invariantId: corpus.invariants[0]!.invariantId,
        })),
        reports: mismatchedReports,
        complete: true,
      }),
    ).toThrow();
  });
});
