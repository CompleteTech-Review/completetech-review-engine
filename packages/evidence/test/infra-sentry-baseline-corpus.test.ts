import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  projectManifestValidation,
  type ManifestInventoryFile,
  type ManifestReportEntry,
  type ManifestResource,
} from '../src/manifest-validation-evidence.js';

type ProjectedStatus =
  'valid' | 'invalid' | 'skipped' | 'unsupported-schema' | 'conflict' | 'unknown';
type Alternative = {
  status: 'valid' | 'invalid' | 'skipped' | 'unsupported-schema';
  schemaVersion?: string;
};
type ResourceLabel = ManifestResource & {
  path: string;
  status: ProjectedStatus;
  schemaVersion?: string;
  alternatives?: Alternative[];
};
type DiagnosticLabel = {
  code: 'conflicting-results' | 'unmatched-result';
  path: string;
  resource: ManifestResource;
};
type Case = {
  id: string;
  head: 'seeded' | 'clean';
  input: {
    inventory: ManifestInventoryFile[];
    report: ManifestReportEntry[];
  };
  expected: {
    resources: ResourceLabel[];
    diagnostics: DiagnosticLabel[];
  };
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/infra-sentry-baseline-v1/corpus.json', import.meta.url),
);

const REQUIRED_CASE_IDS = [
  'seeded-repeated-names',
  'corrected-clean',
  'unreported-and-non-invalid-outcomes',
  'conflict-and-duplicate',
  'unmatched-and-invalid',
  'multi-file-seeded',
] as const;

const identityKey = (item: ManifestResource & { path: string }) =>
  JSON.stringify([
    item.path,
    item.documentIndex,
    item.apiVersion,
    item.kind,
    item.name,
    item.namespace ?? null,
  ]);

const isNonInvalidOutcome = (
  status: string,
): status is Exclude<ProjectedStatus, 'valid' | 'invalid'> =>
  status === 'unknown' ||
  status === 'conflict' ||
  status === 'skipped' ||
  status === 'unsupported-schema';

const resourceLabelKey = (
  item: ManifestResource & {
    path: string;
    status: string;
    schemaVersion?: string | undefined;
    alternatives?: readonly { status: string; schemaVersion?: string | undefined }[] | undefined;
  },
) =>
  JSON.stringify([
    item.path,
    item.documentIndex,
    item.apiVersion,
    item.kind,
    item.name,
    item.namespace ?? null,
    item.status,
    item.schemaVersion ?? null,
    item.alternatives?.map((alt) => [alt.status, alt.schemaVersion ?? null]) ?? null,
  ]);

const diagnosticKey = (item: DiagnosticLabel) =>
  JSON.stringify([
    item.code,
    item.path,
    item.resource.documentIndex,
    item.resource.apiVersion,
    item.resource.kind,
    item.resource.name,
    item.resource.namespace ?? null,
  ]);

function scoreKeys(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): { version: number; cases: Case[] } {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    cases: Case[];
  };
  expect(corpus.version).toBe(1);
  expect(corpus.cases.length).toBeGreaterThan(0);
  const ids = corpus.cases.map((item) => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  return corpus;
}

describe('InfraSentry baseline corpus v1', () => {
  it('replays projectManifestValidation and scores invalid and non-invalid outcomes separately', () => {
    const corpus = loadCorpus();

    const expectedInvalid: string[] = [];
    const actualInvalid: string[] = [];
    const outcomeKeys: Record<
      Exclude<ProjectedStatus, 'valid' | 'invalid'>,
      { expected: string[]; actual: string[] }
    > = {
      unknown: { expected: [], actual: [] },
      conflict: { expected: [], actual: [] },
      skipped: { expected: [], actual: [] },
      'unsupported-schema': { expected: [], actual: [] },
    };
    const expectedDiagnostics: string[] = [];
    const actualDiagnostics: string[] = [];

    for (const item of corpus.cases) {
      const result = projectManifestValidation(item.input);

      // Every projected resource must keep the static_tool evidence ceiling.
      expect(
        result.resources.every((r) => r.evidenceLevel === 'static_tool'),
        item.id,
      ).toBe(true);

      // One-to-one exact match of every resource outcome per case.
      const caseResourceScore = scoreKeys(
        item.expected.resources.map(resourceLabelKey),
        result.resources.map(resourceLabelKey),
      );
      expect(caseResourceScore.extras, `${item.id}: extra resource outcomes`).toBe(0);
      expect(caseResourceScore.misses, `${item.id}: missed resource outcomes`).toBe(0);

      // One-to-one exact match of every diagnostic per case.
      const caseDiagScore = scoreKeys(
        item.expected.diagnostics.map(diagnosticKey),
        result.diagnostics.map(diagnosticKey),
      );
      expect(caseDiagScore.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(caseDiagScore.misses, `${item.id}: missed diagnostics`).toBe(0);

      // Collect invalid resource scores by file, document index, and full identity.
      for (const r of item.expected.resources) {
        if (r.status === 'invalid') expectedInvalid.push(identityKey(r));
        else if (r.status !== 'valid') outcomeKeys[r.status].expected.push(identityKey(r));
      }
      for (const r of result.resources) {
        if (r.status === 'invalid') actualInvalid.push(identityKey(r));
        else if (isNonInvalidOutcome(r.status)) outcomeKeys[r.status].actual.push(identityKey(r));
      }
      expectedDiagnostics.push(...item.expected.diagnostics.map(diagnosticKey));
      actualDiagnostics.push(...result.diagnostics.map(diagnosticKey));
    }

    const invalidScore = scoreKeys(expectedInvalid, actualInvalid);
    const unknownScore = scoreKeys(outcomeKeys.unknown.expected, outcomeKeys.unknown.actual);
    const conflictScore = scoreKeys(outcomeKeys.conflict.expected, outcomeKeys.conflict.actual);
    const skippedScore = scoreKeys(outcomeKeys.skipped.expected, outcomeKeys.skipped.actual);
    const unsupportedScore = scoreKeys(
      outcomeKeys['unsupported-schema'].expected,
      outcomeKeys['unsupported-schema'].actual,
    );
    const diagnosticScore = scoreKeys(expectedDiagnostics, actualDiagnostics);

    console.info('infra-sentry invalid resource score', invalidScore);
    console.info('infra-sentry non-invalid outcome scores', {
      unknown: unknownScore,
      conflict: conflictScore,
      skipped: skippedScore,
      unsupportedSchema: unsupportedScore,
    });
    console.info('infra-sentry diagnostic score', diagnosticScore);

    expect(invalidScore).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownScore).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(conflictScore).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(skippedScore).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unsupportedScore).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(diagnosticScore).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects a missing case and detects a changed label', () => {
    const corpus = loadCorpus();

    // Missing case must be rejected.
    const missing = corpus.cases.filter((item) => item.id !== 'corrected-clean');
    expect([...missing.map((item) => item.id)].sort()).not.toEqual([...REQUIRED_CASE_IDS].sort());

    // Changing one expected invalid label (namespace alpha instead of beta) must yield 1 extra and 1 miss.
    const seeded = corpus.cases.find((item) => item.id === 'seeded-repeated-names')!;
    const actualInvalid = projectManifestValidation(seeded.input)
      .resources.filter((r) => r.status === 'invalid')
      .map(identityKey);
    const changedExpected = seeded.expected.resources
      .filter((r) => r.status === 'invalid')
      .map((r) => identityKey({ ...r, namespace: 'alpha' }));
    expect(scoreKeys(changedExpected, actualInvalid)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });

    // Duplicate actual identity cannot consume the same label twice.
    expect(scoreKeys(actualInvalid, [...actualInvalid, ...actualInvalid])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
