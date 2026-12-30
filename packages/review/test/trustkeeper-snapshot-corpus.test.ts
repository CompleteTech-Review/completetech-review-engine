import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assessTrustKeeperCiSnapshot } from '../src/trust-keeper-ci.js';

type EvidenceLevel = 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
interface Label {
  readonly findingId: string;
  readonly evidenceLevel: EvidenceLevel;
}
interface CorpusCase {
  readonly id: string;
  readonly complete: boolean;
  readonly findings: readonly {
    readonly id: string;
    readonly headSha: string;
    readonly evidenceLevel: EvidenceLevel;
  }[];
  readonly evidence: readonly Record<string, unknown>[];
  readonly expected: {
    readonly levels: readonly Label[];
    readonly cards: readonly { readonly findingId: string; readonly message: string }[];
    readonly summary: string;
  };
}
interface Corpus {
  readonly version: number;
  readonly corpusId: string;
  readonly scope: {
    readonly installationId: number;
    readonly repositoryId: number;
    readonly headSha: string;
  };
  readonly cases: readonly CorpusCase[];
}
interface Score {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precisionDenominator: number;
  readonly recallDenominator: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/trustkeeper-snapshot-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredCaseIds = [
  'two-findings-independent-match',
  'runtime-confirmation',
  'stronger-prior-level',
  'clean-negative-and-tier-zero',
  'incomplete-empty-evidence',
  'complete-empty-snapshot',
] as const;

function readCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.corpusId).toBe('trustkeeper-snapshot-corpus-v1');
  const ids = corpus.cases.map((item) => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

function labelKey(label: Label): string {
  return JSON.stringify([label.findingId, label.evidenceLevel]);
}

function scoreOneToOne(expected: readonly Label[], actual: readonly Label[]): Score {
  const remaining = expected.map(labelKey);
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.indexOf(labelKey(label));
    if (index === -1) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

describe('TrustKeeper complete snapshot synthetic corpus v1', () => {
  it('replays stable cases, independently labeled finding levels, and availability text', () => {
    const corpus = readCorpus();
    const expectedAll: Label[] = [];
    const actualAll: Label[] = [];

    for (const item of corpus.cases) {
      const result = assessTrustKeeperCiSnapshot({
        scope: corpus.scope,
        findings: item.findings,
        evidence: item.evidence,
        complete: item.complete,
      });
      const actualLevels = result.findings.map(({ id, evidenceLevel }) => ({
        findingId: id,
        evidenceLevel,
      }));
      const actualCards = result.findings.map(({ id, card }) => ({ findingId: id, message: card }));
      expect(actualLevels, `${item.id}: per-finding resulting levels`).toEqual(
        item.expected.levels,
      );
      expect(actualCards, `${item.id}: finding card availability`).toEqual(item.expected.cards);
      expect(result.summary, `${item.id}: summary availability`).toBe(item.expected.summary);

      expectedAll.push(...item.expected.levels);
      actualAll.push(...actualLevels);
    }

    const score = scoreOneToOne(expectedAll, actualAll);
    expect(score).toEqual({
      truePositives: expectedAll.length,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: expectedAll.length,
      recallDenominator: expectedAll.length,
      precision: 1,
      recall: 1,
    });
  });

  it('scores finding and resulting level together, one to one, including a changed-label miss and extra', () => {
    const corpus = readCorpus();
    const item = corpus.cases.find((candidate) => candidate.id === 'runtime-confirmation');
    expect(item).toBeDefined();
    const result = assessTrustKeeperCiSnapshot({
      scope: corpus.scope,
      findings: item!.findings,
      evidence: item!.evidence,
      complete: item!.complete,
    });
    const actual: Label[] = result.findings.map(({ id, evidenceLevel }) => ({
      findingId: id,
      evidenceLevel,
    }));
    const changed: Label[] = [{ findingId: 'oauth-state-check', evidenceLevel: 'test_reproduced' }];
    expect(scoreOneToOne(changed, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });
    expect(scoreOneToOne([], [])).toEqual({
      truePositives: 0,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 0,
      recallDenominator: 0,
      precision: null,
      recall: null,
    });
  });
});
