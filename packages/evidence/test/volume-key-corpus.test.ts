import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  checkHelmVolumeKeyCoverage,
  type HelmMissingConfigMapKeyFinding,
  type HelmOptionalMissingConfigMapKeyFinding,
  type HelmUnfilteredConfigMapMountFinding,
  type HelmVolumeKeyCoverageInput,
  type HelmVolumeKeyCoverageResult,
} from '../src/helm-volume-key-coverage.js';

type ExpectedResult = Pick<
  HelmVolumeKeyCoverageResult,
  | 'status'
  | 'evidenceCeiling'
  | 'missingKeys'
  | 'optionalReferences'
  | 'unfilteredMounts'
  | 'unavailableKeyInventories'
  | 'ambiguousResources'
  | 'unresolvedResources'
  | 'diagnostics'
>;

type CorpusCase = {
  id: string;
  description: string;
  determinate: boolean;
  input: HelmVolumeKeyCoverageInput;
  expected: ExpectedResult;
};

type Corpus = {
  version: number;
  corpusId: string;
  description: string;
  cases: CorpusCase[];
};

type ScoreMetrics = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number | null;
  recall: number | null;
};

type DeterminateFinding =
  | HelmMissingConfigMapKeyFinding
  | HelmOptionalMissingConfigMapKeyFinding
  | HelmUnfilteredConfigMapMountFinding;

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/volume-key-corpus-v1/corpus.json', import.meta.url),
);

const FORBIDDEN_KEYS = new Set([
  'data',
  'binaryData',
  'stringData',
  'value',
  'values',
  'secret',
  'secretName',
]);

const loadCorpus = (): Corpus => JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

const pickResult = (result: HelmVolumeKeyCoverageResult): ExpectedResult => ({
  status: result.status,
  evidenceCeiling: result.evidenceCeiling,
  missingKeys: result.missingKeys,
  optionalReferences: result.optionalReferences,
  unfilteredMounts: result.unfilteredMounts,
  unavailableKeyInventories: result.unavailableKeyInventories,
  ambiguousResources: result.ambiguousResources,
  unresolvedResources: result.unresolvedResources,
  diagnostics: result.diagnostics,
});

const missingKeyLabel = (caseId: string, finding: HelmMissingConfigMapKeyFinding): string =>
  JSON.stringify([
    caseId,
    finding.code,
    finding.workload.apiVersion,
    finding.workload.kind,
    finding.workload.namespace ?? null,
    finding.workload.name,
    finding.workload.source.templatePath,
    finding.workload.source.documentIndex,
    finding.volumeName,
    finding.sourceKind,
    finding.configMap.namespace ?? null,
    finding.configMap.name,
    finding.configMapSource.templatePath,
    finding.configMapSource.documentIndex,
    finding.key,
    finding.optional,
    finding.evidenceLevel,
  ]);

const determinateFindingLabel = (caseId: string, finding: DeterminateFinding): string =>
  JSON.stringify([
    caseId,
    finding.code,
    finding.workload.apiVersion,
    finding.workload.kind,
    finding.workload.namespace ?? null,
    finding.workload.name,
    finding.workload.source.templatePath,
    finding.workload.source.documentIndex,
    finding.volumeName,
    finding.sourceKind,
    finding.configMap.namespace ?? null,
    finding.configMap.name,
    finding.configMapSource.templatePath,
    finding.configMapSource.documentIndex,
    'key' in finding ? finding.key : null,
    finding.optional,
    finding.evidenceLevel,
  ]);

function scoreLabels(expected: readonly string[], actual: readonly string[]): ScoreMetrics {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = unmatched.indexOf(observation);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function collectForbiddenKeyPaths(value: unknown, path: string, found: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectForbiddenKeyPaths(item, `${path}[${index}]`, found));
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  for (const [key, entry] of Object.entries(value)) {
    const nextPath = `${path}.${key}`;
    if (FORBIDDEN_KEYS.has(key)) found.push(nextPath);
    if (key === 'kind' && entry === 'Secret') found.push(`${nextPath}=Secret`);
    if (key === 'sourceKind' && entry === 'secret') found.push(`${nextPath}=secret`);
    collectForbiddenKeyPaths(entry, nextPath, found);
  }
}

function evaluateCorpus(
  corpus: Corpus,
  runner: (input: HelmVolumeKeyCoverageInput) => HelmVolumeKeyCoverageResult,
) {
  const expectedMissing: string[] = [];
  const actualMissing: string[] = [];
  const expectedDeterminate: string[] = [];
  const actualDeterminate: string[] = [];
  const unknowns = {
    cases: 0,
    unavailableKeyInventories: 0,
    ambiguousResources: 0,
    unresolvedResources: 0,
    inconclusiveRenders: 0,
  };
  const mismatches: string[] = [];

  for (const item of corpus.cases) {
    const result = pickResult(runner(item.input));
    if (!isDeepStrictEqual(result, item.expected)) {
      mismatches.push(item.id);
    }

    if (item.determinate) {
      expectedMissing.push(...item.expected.missingKeys.map((f) => missingKeyLabel(item.id, f)));
      actualMissing.push(...result.missingKeys.map((f) => missingKeyLabel(item.id, f)));

      const expectedAll: DeterminateFinding[] = [
        ...item.expected.missingKeys,
        ...item.expected.optionalReferences,
        ...item.expected.unfilteredMounts,
      ];
      const actualAll: DeterminateFinding[] = [
        ...result.missingKeys,
        ...result.optionalReferences,
        ...result.unfilteredMounts,
      ];
      expectedDeterminate.push(...expectedAll.map((f) => determinateFindingLabel(item.id, f)));
      actualDeterminate.push(...actualAll.map((f) => determinateFindingLabel(item.id, f)));
    } else {
      unknowns.cases++;
      unknowns.unavailableKeyInventories += result.unavailableKeyInventories.length;
      unknowns.ambiguousResources += result.ambiguousResources.length;
      unknowns.unresolvedResources += result.unresolvedResources.length;
      if (result.status === 'inconclusive') unknowns.inconclusiveRenders++;
    }
  }

  return {
    mismatches,
    missingKeyScores: scoreLabels(expectedMissing, actualMissing),
    determinateScores: scoreLabels(expectedDeterminate, actualDeterminate),
    unknowns,
  };
}

describe('Helm volume key coverage corpus v1', () => {
  it('contains key names only and no configuration values or Secrets', () => {
    const corpus = loadCorpus();
    expect(corpus.version).toBe(1);
    expect(corpus.corpusId).toBe('volume-key-corpus-v1');

    const forbidden: string[] = [];
    for (const item of corpus.cases) {
      collectForbiddenKeyPaths(item.input, item.id, forbidden);
    }
    expect(forbidden).toEqual([]);
  });

  it('matches independently authored results and attribution, scores determinate cases, and reports unknowns separately', () => {
    const corpus = loadCorpus();
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'ambiguous-same-namespace-configmap',
        'complete-valid-projections',
        'direct-missing-one-key',
        'incomplete-render-inconclusive',
        'matching-names-across-namespaces',
        'optional-missing-key',
        'partial-unavailable-key-inventory',
        'projected-missing-one-key',
        'repeated-key-selections',
        'unfiltered-mount',
        'unresolved-omitted-namespace',
      ].sort(),
    );

    for (const item of corpus.cases) {
      const result = checkHelmVolumeKeyCoverage(item.input);
      expect(pickResult(result), item.id).toEqual(item.expected);
    }

    const evaluation = evaluateCorpus(corpus, checkHelmVolumeKeyCoverage);
    console.info('Volume key corpus v1 evaluation scores', {
      missingKeyScores: evaluation.missingKeyScores,
      determinateScores: evaluation.determinateScores,
      unknowns: evaluation.unknowns,
    });

    expect(evaluation.mismatches).toEqual([]);
    expect(evaluation.missingKeyScores).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(evaluation.determinateScores).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(evaluation.unknowns).toEqual({
      cases: 4,
      unavailableKeyInventories: 1,
      ambiguousResources: 1,
      unresolvedResources: 1,
      inconclusiveRenders: 1,
    });
  });

  it('fails scoring and exact checks on a missed positive, spurious finding, or wrong attribution', () => {
    const corpus = loadCorpus();

    const missedPositive = evaluateCorpus(corpus, (input) => {
      const result = checkHelmVolumeKeyCoverage(input);
      if (input.renderRevision === 'rev-projected-missing-1') {
        return { ...result, missingKeys: [] };
      }
      return result;
    });
    expect(missedPositive.mismatches).toEqual(['projected-missing-one-key']);
    expect(missedPositive.missingKeyScores).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 0.75,
    });

    const spuriousFinding = evaluateCorpus(corpus, (input) => {
      const result = checkHelmVolumeKeyCoverage(input);
      if (input.renderRevision === 'rev-valid-1') {
        return {
          ...result,
          missingKeys: [
            {
              code: 'missing-configmap-key',
              key: 'app.conf',
              workload: {
                apiVersion: 'apps/v1',
                kind: 'Deployment',
                name: 'gateway',
                namespace: 'core',
                source: { templatePath: 'templates/gateway.yaml', documentIndex: 0 },
              },
              volumeName: 'direct-cfg',
              sourceKind: 'configMap',
              configMap: { name: 'runtime-config', namespace: 'core' },
              configMapSource: { templatePath: 'templates/runtime-cm.yaml', documentIndex: 0 },
              optional: false,
              evidenceLevel: 'static_tool',
            },
          ],
        };
      }
      return result;
    });
    expect(spuriousFinding.mismatches).toEqual(['complete-valid-projections']);
    expect(spuriousFinding.missingKeyScores).toEqual({
      truePositives: 4,
      falsePositives: 1,
      misses: 0,
      precision: 0.8,
      recall: 1,
    });

    const wrongAttribution = evaluateCorpus(corpus, (input) => {
      const result = checkHelmVolumeKeyCoverage(input);
      if (input.renderRevision === 'rev-ns-1') {
        return {
          ...result,
          missingKeys: result.missingKeys.map((finding) => ({
            ...finding,
            configMapSource: {
              templatePath: 'templates/alpha-configmap.yaml',
              documentIndex: 0,
            },
          })),
        };
      }
      return result;
    });
    expect(wrongAttribution.mismatches).toEqual(['matching-names-across-namespaces']);
    expect(wrongAttribution.missingKeyScores).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });
});
