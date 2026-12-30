import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  mapPolicyControlEvidence,
  type MappedPolicyObservation,
  type PolicyControlMappingStatus,
  type PolicyControlMappingTable,
  type PolicyMappingRevisions,
  type PolicyObservation,
  type PolicyObservationLocation,
} from '../src/policy-control-mapping.js';

interface ExpectedObservation {
  readonly ruleId: string;
  readonly location: PolicyObservationLocation;
  readonly status: PolicyControlMappingStatus;
  readonly controlIds: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly revisions: PolicyMappingRevisions;
  readonly mappings: PolicyControlMappingTable;
  readonly observations: readonly PolicyObservation[];
  readonly expected: {
    readonly evidenceLevel: 'model_inferred';
    readonly results: readonly ExpectedObservation[];
  };
}

interface Corpus {
  readonly version: number;
  readonly corpusId: string;
  readonly description: string;
  readonly cases: readonly CorpusCase[];
}

interface OutcomeScore {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precisionDenominator: number;
  readonly recallDenominator: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/trust-keeper-baseline-v1/corpus.json', import.meta.url),
);

const requiredCaseIds = [
  'clean-empty-observations',
  'two-locations-one-rule',
  'unambiguous-mapping',
  'competing-entries',
  'stale-bundle-revision',
] as const;

const verdictPattern =
  /\b(compliant|non[-_ ]?compliant|compliance|verdict|passed|failed|approved|rejected|certified|executed)\b/i;

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.corpusId).toBe('trust-keeper-baseline-v1');
  expect(corpus.cases.length).toBeGreaterThan(0);
  const ids = corpus.cases.map((item) => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

function projectObservation(
  item: MappedPolicyObservation | ExpectedObservation,
): ExpectedObservation {
  return {
    ruleId: item.ruleId,
    location: {
      path: item.location.path,
      ...(item.location.line === undefined ? {} : { line: item.location.line }),
      ...(item.location.column === undefined ? {} : { column: item.location.column }),
      ...(item.location.endLine === undefined ? {} : { endLine: item.location.endLine }),
      ...(item.location.endColumn === undefined ? {} : { endColumn: item.location.endColumn }),
    },
    status: item.status,
    controlIds: [...item.controlIds],
    evidenceLevel: item.evidenceLevel,
  };
}

function observationKey(item: ExpectedObservation): string {
  return JSON.stringify([
    item.ruleId,
    item.location.path,
    item.location.line ?? null,
    item.location.column ?? null,
    item.location.endLine ?? null,
    item.location.endColumn ?? null,
    item.status,
    [...item.controlIds].sort(),
    item.evidenceLevel,
  ]);
}

function scoreOneToOne(
  expected: readonly ExpectedObservation[],
  actual: readonly ExpectedObservation[],
): OutcomeScore {
  const remaining = expected.map(observationKey);
  let truePositives = 0;
  for (const item of actual) {
    const key = observationKey(item);
    const index = remaining.indexOf(key);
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
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

describe('TrustKeeper synthetic baseline corpus v1', () => {
  it('replays every hand-labeled case and scores mapped, unmapped and ambiguous outcomes separately', () => {
    const corpus = loadCorpus();
    const expectedAll: ExpectedObservation[] = [];
    const actualAll: ExpectedObservation[] = [];

    for (const item of corpus.cases) {
      const result = mapPolicyControlEvidence(item.revisions, item.mappings, item.observations);
      expect(result.evidenceLevel, `${item.id}: top-level evidenceLevel`).toBe('model_inferred');
      expect(result.evidence, `${item.id}: top-level evidence`).toEqual({
        source: 'model',
        tier: 0,
      });
      expect(JSON.stringify(result), `${item.id}: must not imply compliance verdict`).not.toMatch(
        verdictPattern,
      );

      for (const entry of result.results) {
        expect(entry.evidenceLevel, `${item.id}: observation evidenceLevel`).toBe('model_inferred');
        expect(entry.evidence, `${item.id}: observation evidence`).toEqual({
          source: 'model',
          tier: 0,
        });
      }

      const actual = result.results.map(projectObservation);
      const expected = item.expected.results.map(projectObservation);
      const caseScore = scoreOneToOne(expected, actual);
      expect(caseScore.falsePositives, `${item.id}: unexpected false positives`).toBe(0);
      expect(caseScore.misses, `${item.id}: unexpected misses`).toBe(0);

      expectedAll.push(...expected);
      actualAll.push(...actual);
    }

    const mappedScore = scoreOneToOne(
      expectedAll.filter((item) => item.status === 'mapped'),
      actualAll.filter((item) => item.status === 'mapped'),
    );
    const unmappedScore = scoreOneToOne(
      expectedAll.filter((item) => item.status === 'unmapped'),
      actualAll.filter((item) => item.status === 'unmapped'),
    );
    const ambiguousScore = scoreOneToOne(
      expectedAll.filter((item) => item.status === 'ambiguous'),
      actualAll.filter((item) => item.status === 'ambiguous'),
    );

    console.info('trust-keeper-baseline-v1 mapped', mappedScore);
    console.info('trust-keeper-baseline-v1 unmapped', unmappedScore);
    console.info('trust-keeper-baseline-v1 ambiguous', ambiguousScore);

    expect(mappedScore).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });
    expect(unmappedScore).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 1,
      recall: 1,
    });
    expect(ambiguousScore).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 1,
      recall: 1,
    });
  });

  it('fails when a label changes, rejects duplicate consumption and requires all corpus cases', () => {
    const corpus = loadCorpus();

    const missingCase = corpus.cases.filter((item) => item.id !== 'stale-bundle-revision');
    expect(() =>
      expect(missingCase.map((item) => item.id).sort()).toEqual([...requiredCaseIds].sort()),
    ).toThrow();

    const twoLocations = corpus.cases.find((item) => item.id === 'two-locations-one-rule');
    expect(twoLocations).toBeDefined();
    const mappedResult = mapPolicyControlEvidence(
      twoLocations!.revisions,
      twoLocations!.mappings,
      twoLocations!.observations,
    ).results.map(projectObservation);
    expect(mappedResult).toHaveLength(2);

    const changedLabels: ExpectedObservation[] = [
      { ...twoLocations!.expected.results[0]!, controlIds: ['CTRL-9.9.9'] },
      twoLocations!.expected.results[1]!,
    ];
    expect(scoreOneToOne(changedLabels, mappedResult)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 0.5,
      recall: 0.5,
    });
    expect(() => {
      const score = scoreOneToOne(changedLabels, mappedResult);
      expect(score.falsePositives).toBe(0);
      expect(score.misses).toBe(0);
    }).toThrow();

    // One duplicate actual observation cannot consume the same label twice.
    expect(
      scoreOneToOne(twoLocations!.expected.results, [...mappedResult, mappedResult[0]!]),
    ).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 0,
      precisionDenominator: 3,
      recallDenominator: 2,
      precision: 2 / 3,
      recall: 1,
    });

    // Zero denominators are explicit and return null rather than NaN.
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
