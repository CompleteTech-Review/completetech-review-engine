import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BROWSER_SUPPORT_CHECK_VERSION,
  checkBrowserSupport,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
} from '../src/browser-support-check.js';

interface Case {
  readonly id: string;
  readonly kind: 'seeded' | 'clean';
  readonly description: string;
  readonly input: BrowserSupportInput;
  readonly expected: readonly BrowserSupportDiagnostic[];
}

interface Corpus {
  readonly version: number;
  readonly tableRevision: string;
  readonly description: string;
  readonly cases: readonly Case[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/platform-scout-baseline-v1/corpus.json', import.meta.url),
);

const requiredCaseIds = [
  'mixed-change',
  'mixed-repair',
  'partial-support',
  'absent-version',
  'conflicting-row',
  'repeated-uses',
];

function fullDiagnosticKey(item: BrowserSupportDiagnostic): string {
  return JSON.stringify([
    item.feature,
    item.source.repository,
    item.source.revision,
    item.source.path,
    item.source.line,
    item.target ? [item.target.browser, item.target.version] : null,
    item.status,
    item.reason,
    [...item.flags].sort(),
  ]);
}

function unsupportedTargetKey(item: BrowserSupportDiagnostic): string {
  return JSON.stringify([
    item.source.repository,
    item.source.revision,
    item.source.path,
    item.source.line,
    item.feature,
    item.target ? [item.target.browser, item.target.version] : null,
  ]);
}

// Match multisets one to one so repeated observations consume each label at most once.
function scoreKeys(actual: readonly string[], expected: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index === -1) continue;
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

function validateCorpusCases(cases: readonly Case[]): void {
  if (cases.length === 0) {
    throw new Error('corpus must not be empty');
  }
  const ids = cases.map((item) => item.id);
  if (new Set(ids).size !== ids.length) {
    throw new Error('corpus contains duplicate case ids');
  }
  const missing = requiredCaseIds.filter((id) => !ids.includes(id));
  const unexpected = ids.filter((id) => !requiredCaseIds.includes(id));
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      `corpus case mismatch: missing=${JSON.stringify(missing)} unexpected=${JSON.stringify(unexpected)}`,
    );
  }
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.tableRevision).toBe('fictional-support-v1');
  validateCorpusCases(corpus.cases);
  return corpus;
}

describe('PlatformScout baseline corpus v1', () => {
  it('runs checkBrowserSupport on every case and reports per-status scores', () => {
    const corpus = loadCorpus();
    const actualAll: BrowserSupportDiagnostic[] = [];
    const expectedAll: BrowserSupportDiagnostic[] = [];

    for (const item of corpus.cases) {
      const result = checkBrowserSupport(item.input);
      expect(result.provenance, `${item.id}: provenance`).toEqual({
        validatorVersion: BROWSER_SUPPORT_CHECK_VERSION,
        tableRevision: corpus.tableRevision,
        evidenceLevel: 'static_tool',
      });
      const caseScore = scoreKeys(
        result.diagnostics.map(fullDiagnosticKey),
        item.expected.map(fullDiagnosticKey),
      );
      expect(caseScore.extras, `${item.id}: extras`).toBe(0);
      expect(caseScore.misses, `${item.id}: misses`).toBe(0);
      actualAll.push(...result.diagnostics);
      expectedAll.push(...item.expected);
    }

    const unsupportedScore = scoreKeys(
      actualAll.filter((d) => d.status === 'unsupported').map(unsupportedTargetKey),
      expectedAll.filter((d) => d.status === 'unsupported').map(unsupportedTargetKey),
    );
    console.info('unsupported location/feature/target scores', unsupportedScore);
    expect(unsupportedScore).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const partialScore = scoreKeys(
      actualAll.filter((d) => d.status === 'partial').map(fullDiagnosticKey),
      expectedAll.filter((d) => d.status === 'partial').map(fullDiagnosticKey),
    );
    console.info('partial observation scores', partialScore);
    expect(partialScore).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const unknownScore = scoreKeys(
      actualAll.filter((d) => d.status === 'unknown').map(fullDiagnosticKey),
      expectedAll.filter((d) => d.status === 'unknown').map(fullDiagnosticKey),
    );
    console.info('unknown observation scores', unknownScore);
    expect(unknownScore).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const supportedScore = scoreKeys(
      actualAll.filter((d) => d.status === 'supported').map(fullDiagnosticKey),
      expectedAll.filter((d) => d.status === 'supported').map(fullDiagnosticKey),
    );
    console.info('supported observation scores', supportedScore);
    expect(supportedScore).toEqual({
      truePositives: 7,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    // Unknown and partial observations must never match as known support.
    const nonSupportedActual = actualAll
      .filter((d) => d.status === 'unknown' || d.status === 'partial')
      .map(fullDiagnosticKey);
    const supportedExpected = expectedAll
      .filter((d) => d.status === 'supported')
      .map(fullDiagnosticKey);
    expect(scoreKeys(nonSupportedActual, supportedExpected).truePositives).toBe(0);
  });

  it('rejects missing cases and detects changed or duplicated labels', () => {
    const corpus = loadCorpus();
    expect(() => validateCorpusCases(corpus.cases.slice(1))).toThrow(/missing=/);
    expect(() => validateCorpusCases([])).toThrow(/empty/);

    const mixed = corpus.cases.find((item) => item.id === 'mixed-change');
    expect(mixed).toBeDefined();
    const observed = checkBrowserSupport(mixed!.input).diagnostics;
    const unsupportedObserved = observed
      .filter((d) => d.status === 'unsupported')
      .map(unsupportedTargetKey);
    const unsupportedExpected = mixed!.expected
      .filter((d) => d.status === 'unsupported')
      .map(unsupportedTargetKey);

    expect(unsupportedObserved).toHaveLength(1);
    const changed = [
      unsupportedTargetKey({ ...mixed!.expected[0]!, feature: 'api.wrong-feature' }),
    ];
    expect(scoreKeys(unsupportedObserved, changed)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(
      scoreKeys([...unsupportedObserved, ...unsupportedObserved], unsupportedExpected),
    ).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });

    // Changing status of a partial label to supported must fail exact matching.
    const partial = corpus.cases.find((item) => item.id === 'partial-support');
    expect(partial).toBeDefined();
    const partialObserved = checkBrowserSupport(partial!.input).diagnostics.map(fullDiagnosticKey);
    const partialMislabelled = partial!.expected.map((label, index) =>
      index === 0 ? fullDiagnosticKey({ ...label, status: 'supported' }) : fullDiagnosticKey(label),
    );
    expect(scoreKeys(partialObserved, partialMislabelled)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
