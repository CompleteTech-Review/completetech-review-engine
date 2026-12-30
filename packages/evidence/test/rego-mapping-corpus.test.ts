import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  bridgeRegoDecisionObservations,
  type RegoDecisionObservationResult,
  type RegoRuleCoverageEntry,
  type RegoRuleDecision,
  type RegoRuleInventory,
} from '../src/rego-decision-observations.js';
import type {
  MappedPolicyObservation,
  PolicyControlMappingTable,
  PolicyMappingRevisions,
  PolicyObservationLocation,
} from '../src/policy-control-mapping.js';

interface ExpectedAssociation {
  readonly ruleId: string;
  readonly location: PolicyObservationLocation;
  readonly status: MappedPolicyObservation['status'];
  readonly controlIds: readonly string[];
}

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly revisions: PolicyMappingRevisions;
  readonly inventory: RegoRuleInventory;
  readonly mappings: PolicyControlMappingTable;
  readonly decisions: readonly RegoRuleDecision[];
  readonly expected: {
    readonly coverage: readonly RegoRuleCoverageEntry[];
    readonly associations: readonly ExpectedAssociation[];
    readonly unavailableStatuses: readonly RegoRuleCoverageEntry['status'][];
  };
}

interface Corpus {
  readonly version: number;
  readonly corpusId: string;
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
  new URL('../../../fixtures/evaluation/rego-mapping-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'mixed-decision-outcomes',
  'stale-bundle-mapping',
  'corrected-bundle-revision',
] as const;

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.corpusId).toBe('rego-mapping-corpus-v1');
  const ids = corpus.cases.map((item) => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

function projectAssociation(
  item: MappedPolicyObservation | ExpectedAssociation,
): ExpectedAssociation {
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
  };
}

function coverageKey(item: RegoRuleCoverageEntry): string {
  return JSON.stringify([item.ruleId, item.status]);
}

function associationKey(item: ExpectedAssociation): string {
  return JSON.stringify([
    item.ruleId,
    item.location.path,
    item.location.line ?? null,
    item.location.column ?? null,
    item.location.endLine ?? null,
    item.location.endColumn ?? null,
    item.status,
    [...item.controlIds].sort(),
  ]);
}

function score<T>(expected: readonly T[], actual: readonly T[], key: (item: T) => string): Score {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(key(item));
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

function replay(item: CorpusCase): RegoDecisionObservationResult {
  return bridgeRegoDecisionObservations(
    item.revisions,
    item.mappings,
    item.inventory,
    item.decisions,
  );
}

describe('TrustKeeper Rego mapping corpus v1', () => {
  it('replays exact inventory coverage and separately scores attributable violation associations', () => {
    const corpus = loadCorpus();
    const expectedCoverage: RegoRuleCoverageEntry[] = [];
    const actualCoverage: RegoRuleCoverageEntry[] = [];
    const expectedAssociations: ExpectedAssociation[] = [];
    const actualAssociations: ExpectedAssociation[] = [];
    const unavailableCases: RegoRuleCoverageEntry[] = [];

    for (const item of corpus.cases) {
      const result = replay(item);
      expect(result.evidenceLevel, `${item.id}: evidence ceiling`).toBe('model_inferred');
      expect(result.evidence, `${item.id}: evidence provenance`).toEqual({
        source: 'model',
        tier: 0,
      });

      expect(result.coverage, `${item.id}: exact rule coverage`).toEqual(item.expected.coverage);
      expect(result.unavailableCoverage, `${item.id}: unavailable rules`).toEqual(
        item.expected.unavailableStatuses.map((status) => ({
          ruleId: item.expected.coverage.find((entry) => entry.status === status)?.ruleId,
          status,
        })),
      );

      const projected = result.mappedViolations.map(projectAssociation);
      expect(score(item.expected.associations, projected, associationKey).falsePositives).toBe(0);
      expect(score(item.expected.associations, projected, associationKey).misses).toBe(0);
      expect(projected).toEqual(item.expected.associations);

      // Unavailable decisions and conflicts never produce a control association.
      const unavailableRuleIds = new Set(result.unavailableCoverage.map((entry) => entry.ruleId));
      expect(result.mappedViolations.every((entry) => !unavailableRuleIds.has(entry.ruleId))).toBe(
        true,
      );
      expect(
        result.mappedViolations.every((entry) => entry.evidenceLevel === 'model_inferred'),
      ).toBe(true);

      expectedCoverage.push(...item.expected.coverage);
      actualCoverage.push(...result.coverage);
      expectedAssociations.push(...item.expected.associations);
      actualAssociations.push(...projected);
      unavailableCases.push(...result.unavailableCoverage);
    }

    const coverageScore = score(expectedCoverage, actualCoverage, coverageKey);
    const associationScore = score(expectedAssociations, actualAssociations, associationKey);
    console.info('rego-mapping-corpus-v1 coverage', coverageScore);
    console.info('rego-mapping-corpus-v1 associations', associationScore);
    console.info('rego-mapping-corpus-v1 unavailable cases', unavailableCases);

    expect(coverageScore).toEqual({
      truePositives: 9,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 9,
      recallDenominator: 9,
      precision: 1,
      recall: 1,
    });
    expect(associationScore).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
    expect(unavailableCases).toEqual([
      { ruleId: 'authz.conflicting_rule', status: 'conflicting' },
      { ruleId: 'authz.failed_rule', status: 'failed' },
      { ruleId: 'authz.missing_rule', status: 'missing' },
      { ruleId: 'authz.undefined_rule', status: 'undefined' },
    ]);
  });

  it('requires all independently labeled cases and makes a wrong control label fail', () => {
    const corpus = loadCorpus();
    expect(() =>
      expect(
        corpus.cases
          .filter((item) => item.id !== 'corrected-bundle-revision')
          .map((item) => item.id)
          .sort(),
      ).toEqual([...requiredCaseIds].sort()),
    ).toThrow();

    const item = corpus.cases.find((entry) => entry.id === 'corrected-bundle-revision')!;
    const actual = replay(item).mappedViolations.map(projectAssociation);
    const wrongLabel = [{ ...item.expected.associations[0]!, controlIds: ['CTRL-9.9-sim'] }];
    const wrongScore = score(wrongLabel, actual, associationKey);
    expect(wrongScore).toMatchObject({ truePositives: 0, falsePositives: 1, misses: 1 });
    expect(() => {
      expect(wrongScore.falsePositives).toBe(0);
      expect(wrongScore.misses).toBe(0);
    }).toThrow();
  });
});
