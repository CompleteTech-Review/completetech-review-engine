import { AGENT_CATALOG } from '@ctr/core';
import {
  evaluationDocumentDigest as digest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import { describe, expect, it } from 'vitest';
import {
  joinCatalogFloorRegression,
  type CatalogManifestMapping,
} from '../src/catalog-floor-regression-join.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

function receipt(mapping: CatalogManifestMapping, run: string, tp: number): EvaluationReceipt {
  const configuration = {
    mode: 'recorded-reference-v1',
    agent: mapping.agentId,
    agentVersion: mapping.agentVersion,
    preset: 'default',
    presetVersion: '1',
    model: 'recorded',
    modelVersion: '1',
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 5000,
  } as const;
  const results: EvaluationCaseResult[] = [
    {
      caseId: 'case-1',
      caseDigest: digest('case-1'),
      headDigest: digest('head'),
      resultDigest: digest([run, tp]),
      status: 'completed',
      truePositives: tp,
      falsePositives: 100 - tp,
      falseNegatives: 100 - tp,
      blockingTruePositives: 0,
      blockingFalsePositives: 0,
      expectedFindings: 100,
      actualFindings: 100,
      clean: false,
      falseBlock: false,
      inlineComments: 0,
      elapsedMs: 10,
      inputTokens: 2,
      outputTokens: 1,
    },
  ];
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${digest([mapping.agentId, run]).slice(-12)}`,
    baselineRunId: null,
    epoch: '1',
    results,
    evidenceDigest: digest({ outcome, results }),
    replayed: false,
    corpusDigest: mapping.corpusDigest,
    configurationDigest: digest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: digest('runner'),
    },
    outcome,
  };
}

function release() {
  const mappings = AGENT_CATALOG.map(({ key }) => ({
    catalogKey: key,
    manifestKey: `manifest-${key}`,
    manifestVersion: 'manifest-2',
    agentId: `runtime-${key}`,
    agentVersion: 'agent-7',
    corpusRevision: 'corpus-3',
    corpusDigest: digest('measured-corpus'),
  }));
  const floors = mappings.map(({ catalogKey, agentVersion, corpusRevision }) => ({
    agentKey: catalogKey,
    specialistRevision: agentVersion,
    corpusRevision,
    floorRevision: 'floor-1',
    minimumPrecision: 0.8,
    minimumRecall: 0.8,
  }));
  const measurements = floors.map(({ agentKey, specialistRevision, corpusRevision }, i) => ({
    agentKey,
    specialistRevision,
    corpusRevision,
    truePositives: i === 0 ? 70 : 90,
    falsePositives: i === 0 ? 30 : 10,
    falseNegatives: i === 0 ? 30 : 10,
  }));
  const changed = mappings.slice(0, 2);
  const candidates = changed.map(
    ({ manifestKey: key, agentId, manifestVersion: version, agentVersion }) => ({
      key,
      agentId,
      version,
      agentVersion,
      provenanceDigest: digest([key, version]),
    }),
  );
  const evaluations = changed.map((mapping, i) => ({
    key: mapping.manifestKey,
    baseline: receipt(mapping, 'before', i === 0 ? 60 : 100),
    candidate: receipt(mapping, 'after', measurements[i]!.truePositives),
  }));
  const matrix = {
    changedKeys: candidates.map(({ key, agentId, version }) => ({
      key,
      agentId,
      baselineVersion: 'manifest-1',
      candidateVersion: version,
    })),
    candidates,
    conformance: candidates.map(({ key, version }) => ({ key, version, passed: true })),
    evaluations,
    bindings: candidates.map(({ key, agentId, version, agentVersion, provenanceDigest }, i) => ({
      key,
      agentId,
      baselineVersion: 'manifest-1',
      candidateVersion: version,
      baselineAgentVersion: agentVersion,
      candidateAgentVersion: agentVersion,
      baselineReceiptDigest: digest(evaluations[i]!.baseline),
      candidateReceiptDigest: digest(evaluations[i]!.candidate),
      candidateProvenanceDigest: provenanceDigest,
    })),
    policy: { version: 1 as const, maxPrecisionDecline: 0.05 },
  };
  return { releaseCandidate: 'synthetic-rc1', mappings, floors, measurements, matrix };
}

describe('catalog floor and manifest regression join', () => {
  it('keeps both outcomes in catalog order even when the inputs and matrix sort differently', () => {
    const input = release();
    input.mappings.reverse();
    input.measurements.reverse();
    input.matrix.candidates.reverse();
    const before = structuredClone(input);
    const report = joinCatalogFloorRegression(input);
    expect(input).toEqual(before);
    expect(report.releaseCandidate).toBe('synthetic-rc1');
    expect(report.entries).toHaveLength(30);
    expect(report.entries.map((row) => row.mapping.catalogKey)).toEqual(
      AGENT_CATALOG.map((a) => a.key),
    );
    expect(report.entries[0]).toMatchObject({
      mapping: { catalogKey: 'spec-trace', manifestKey: 'manifest-spec-trace' },
      floor: { status: 'below_target', precision: 0.7, recall: 0.7 },
      regression: { status: 'passed', comparison: { policy: input.matrix.policy } },
    });
    expect(report.entries[1]).toMatchObject({
      floor: { status: 'measured_success', precision: 0.9 },
      regression: { status: 'regressed' },
    });
    expect(report.matrixStatus).toBe('failed');
    expect(report.floorSummary).toMatchObject({ below_target: 1, measured_success: 29 });
    for (const entry of report.entries.slice(2)) {
      expect(entry.regression).toBeNull();
      expect(entry.floor.status).toBe('measured_success');
    }
  });

  it('applies only the supplied tolerance and floors', () => {
    const input = release();
    input.matrix.policy.maxPrecisionDecline = 0.1;
    input.floors[0]!.minimumPrecision = 0.7;
    input.floors[0]!.minimumRecall = 0.7;
    const report = joinCatalogFloorRegression(input);
    expect(report.matrixStatus).toBe('passed');
    expect(report.floorSummary.measured_success).toBe(30);
    expect(report.entries[1]!.regression?.comparison?.policy).toEqual(input.matrix.policy);
    expect(() =>
      joinCatalogFloorRegression({ ...input, matrix: { ...input.matrix, policy: undefined! } }),
    ).toThrow();
    input.matrix.policy.maxPrecisionDecline = -1;
    expect(() => joinCatalogFloorRegression(input)).toThrow();
  });

  it('preserves missing and failed conformance independently of the floor', () => {
    const input = release();
    input.matrix.conformance.shift();
    input.matrix.conformance[0]!.passed = false;
    const report = joinCatalogFloorRegression(input);
    expect(report.matrixStatus).toBe('failed');
    expect(report.entries[0]).toMatchObject({
      floor: { status: 'below_target' },
      regression: { status: 'missing_evidence', comparison: null },
    });
    expect(report.entries[1]).toMatchObject({
      floor: { status: 'measured_success' },
      regression: { status: 'conformance_failed', comparison: null },
    });
  });

  it('does not fill missing measurements from receipts or invent missing floors', () => {
    const input = release();
    input.measurements.shift();
    input.floors.splice(1, 1);
    input.floors[1]!.corpusRevision = 'older-floor-corpus';
    const { entries } = joinCatalogFloorRegression(input);
    expect(entries[0]).toMatchObject({
      floor: { status: 'missing_measurement', precision: null },
      regression: { status: 'passed' },
    });
    expect(entries[1]).toMatchObject({
      floor: { status: 'missing_floor' },
      regression: { status: 'regressed' },
    });
    expect(entries[2]).toMatchObject({
      floor: { status: 'incomparable_revision' },
      regression: null,
    });
  });

  it('keeps an incomplete evaluation unmeasured and rejects counts attributed to it', () => {
    const input = release();
    const pair = input.matrix.evaluations[0]!;
    const outcome = { status: 'incomplete' as const, metrics: null };
    pair.candidate = {
      ...pair.candidate,
      outcome,
      results: [],
      evidenceDigest: digest({ outcome, results: [] }),
    };
    input.matrix.bindings[0]!.candidateReceiptDigest = digest(pair.candidate);
    expect(() => joinCatalogFloorRegression(input)).toThrow();
    input.measurements.shift();
    expect(joinCatalogFloorRegression(input).entries[0]).toMatchObject({
      floor: { status: 'missing_measurement' },
      regression: { status: 'not_comparable' },
    });
  });

  it.each(['catalogKey', 'manifestKey', 'agentId'] as const)('rejects a repeated %s', (field) => {
    const input = release();
    input.mappings[2]![field] = input.mappings[0]![field];
    expect(() => joinCatalogFloorRegression(input)).toThrow();
  });

  it('requires explicit coverage and rejects unexpected manifest evidence', () => {
    const input = release();
    expect(() =>
      joinCatalogFloorRegression({ ...input, mappings: input.mappings.slice(1) }),
    ).toThrow();
    input.matrix.conformance.push({
      key: input.mappings[2]!.manifestKey,
      version: 'manifest-2',
      passed: true,
    });
    expect(() => joinCatalogFloorRegression(input)).toThrow();
  });

  it('rejects conflicting digest mappings for the same measured corpus revision', () => {
    const input = release();
    input.mappings[2]!.corpusDigest = digest('another corpus');
    expect(() => joinCatalogFloorRegression(input)).toThrow(/corpus/);
  });

  it('distinguishes a missing pair from an unchanged manifest', () => {
    const input = release();
    input.matrix.evaluations.shift();
    const { entries } = joinCatalogFloorRegression(input);
    expect(entries[0]!.regression?.status).toBe('missing_evidence');
    expect(entries[1]!.regression?.status).toBe('regressed');
    expect(entries[2]!.regression).toBeNull();
  });

  it('rejects a different candidate version in the inventory, binding or conformance', () => {
    const input = release();
    input.matrix.candidates[0]!.agentVersion = 'other-runtime';
    expect(() => joinCatalogFloorRegression(input)).toThrow(/inventory/);
    input.matrix.candidates[0]!.agentVersion = input.mappings[0]!.agentVersion;
    input.matrix.bindings[0]!.candidateVersion = 'other-manifest';
    expect(() => joinCatalogFloorRegression(input)).toThrow(/binding/);
    input.matrix.bindings[0]!.candidateVersion = input.mappings[0]!.manifestVersion;
    input.matrix.conformance[0]!.version = 'other-manifest';
    expect(() => joinCatalogFloorRegression(input)).toThrow(/conformance/);
  });

  it('rejects conflicting baseline versions regardless of binding order', () => {
    const input = release();
    const conflict = { ...input.matrix.bindings[0]!, baselineAgentVersion: 'other-runtime' };
    input.matrix.bindings.unshift(conflict);
    expect(() => joinCatalogFloorRegression(input)).toThrow(/binding/);
    input.matrix.bindings.reverse();
    expect(() => joinCatalogFloorRegression(input)).toThrow(/binding/);
  });

  it.each(['specialistRevision', 'corpusRevision'] as const)(
    'rejects stale measurement %s even with matching floor',
    (field) => {
      const input = release();
      input.measurements[0]![field] = input.floors[0]![field] = 'stale';
      expect(() => joinCatalogFloorRegression(input)).toThrow();
    },
  );

  it.each(['agentVersion', 'corpusDigest'] as const)(
    'rejects a rebound candidate with the wrong %s even without conformance',
    (field) => {
      const input = release();
      const pair = input.matrix.evaluations[0]!;
      const other = {
        ...input.mappings[0]!,
        [field]: field === 'agentVersion' ? 'agent-8' : digest('other'),
      };
      pair.candidate = receipt(other, 'after', 70);
      input.matrix.bindings[0]!.candidateReceiptDigest = digest(pair.candidate);
      input.matrix.conformance.shift();
      expect(() => joinCatalogFloorRegression(input)).toThrow();
    },
  );

  it('rejects mismatched counts and invalid inner receipt evidence', () => {
    const input = release();
    input.measurements[0]!.falseNegatives++;
    expect(() => joinCatalogFloorRegression(input)).toThrow();
    input.measurements[0]!.falseNegatives--;
    const pair = input.matrix.evaluations[0]!;
    pair.candidate = { ...pair.candidate, evidenceDigest: digest('wrong') };
    input.matrix.bindings[0]!.candidateReceiptDigest = digest(pair.candidate);
    expect(() => joinCatalogFloorRegression(input)).toThrow();
  });
});
