import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BROWSER_SUPPORT_REGRESSIONS_VERSION,
  findBrowserSupportRegressions,
  type BrowserSupportRegressionInput,
} from '../src/browser-support-regressions.js';
import type { BrowserSupportSource, BrowserTarget } from '../src/browser-support-check.js';

type ExpectedNewIncompatibility = {
  caseId: string;
  id: string;
  feature: string;
  target: BrowserTarget;
  source: BrowserSupportSource;
};

type CorpusCase = {
  id: string;
  description: string;
  input: BrowserSupportRegressionInput;
  expected: {
    absenceClaimAllowed: boolean;
    tableRevision: string | null;
    newIncompatibilities: ExpectedNewIncompatibility[];
    unchangedCount: number;
    indeterminateCount: number;
    unknownReasons: string[];
  };
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/browser-usage-corpus-v1/corpus.json', import.meta.url),
);

const REQUIRED_CASE_IDS = [
  'introduced-unsupported-feature',
  'moved-preexisting-incompatibility',
  'reused-id-different-feature',
  'repaired-new-use',
  'distinct-browser-version-strings',
  'conflicting-support-rows',
  'missing-table-revision',
  'partial-before-inventory',
  'partial-after-inventory',
] as const;

function identity(item: ExpectedNewIncompatibility): string {
  return JSON.stringify([
    item.caseId,
    item.id,
    item.feature,
    item.target.browser,
    item.target.version,
    item.source.repository,
    item.source.revision,
    item.source.path,
    item.source.line,
  ]);
}

function scoreOneToOne(
  expected: readonly ExpectedNewIncompatibility[],
  actual: readonly ExpectedNewIncompatibility[],
) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(identity(item));
    if (index < 0) continue;
    truePositives += 1;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('browser-usage-corpus-v1');
  expect(corpus.agentId).toBe('platformscout');
  expect(corpus.checkerVersion).toBe(BROWSER_SUPPORT_REGRESSIONS_VERSION);
  expect(corpus.scope).toMatch(/synthetic/i);
  expect(corpus.scope).toMatch(/no browser/i);
  expect(corpus.scope).toMatch(/registry/i);
  const ids = corpus.cases.map((entry) => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  for (const entry of corpus.cases) {
    for (const label of entry.expected.newIncompatibilities) {
      expect(label.caseId).toBe(entry.id);
    }
  }
  return corpus;
}

function observeNew(
  caseId: string,
  result: ReturnType<typeof findBrowserSupportRegressions>,
): ExpectedNewIncompatibility[] {
  return result.newIncompatibilities.map((entry) => {
    expect(entry.target).not.toBeNull();
    return {
      caseId,
      id: entry.id,
      feature: entry.feature,
      target: entry.target!,
      source: entry.source,
    };
  });
}

describe('PlatformScout browser usage corpus v1', () => {
  it('requires exact case coverage and matches new incompatibilities one to one', () => {
    const corpus = loadCorpus();
    const expectedAll: ExpectedNewIncompatibility[] = [];
    const actualAll: ExpectedNewIncompatibility[] = [];

    for (const entry of corpus.cases) {
      const result = findBrowserSupportRegressions(entry.input);
      expect(result.provenance.validatorVersion).toBe(BROWSER_SUPPORT_REGRESSIONS_VERSION);
      expect(result.provenance.evidenceLevel).toBe('static_tool');
      expect(result.provenance.tableRevision, entry.id).toBe(entry.expected.tableRevision);
      expect(result.absenceClaimAllowed, entry.id).toBe(entry.expected.absenceClaimAllowed);
      expect(result.unchangedIncompatibilities, entry.id).toHaveLength(
        entry.expected.unchangedCount,
      );
      expect(result.indeterminateIncompatibilities, entry.id).toHaveLength(
        entry.expected.indeterminateCount,
      );
      expect(result.unknown.map((item) => item.reason).sort(), entry.id).toEqual(
        [...entry.expected.unknownReasons].sort(),
      );

      const actual = observeNew(entry.id, result);
      const expected = entry.expected.newIncompatibilities;
      expect(scoreOneToOne(expected, actual), `${entry.id}: new incompatibilities`).toEqual({
        truePositives: expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: expected.length,
        recallDenominator: expected.length,
        precision: expected.length ? 1 : null,
        recall: expected.length ? 1 : null,
      });

      expectedAll.push(...expected);
      actualAll.push(...actual);
    }

    expect(scoreOneToOne(expectedAll, actualAll)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps distinct browser version strings from matching each other', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'distinct-browser-version-strings');
    expect(entry).toBeDefined();
    const result = findBrowserSupportRegressions(entry!.input);
    expect(result.newIncompatibilities.map((item) => item.target)).toEqual([
      { browser: 'northstar', version: '1.0' },
    ]);
    expect(result.unknown.map((item) => ({ target: item.target, reason: item.reason }))).toEqual([
      { target: { browser: 'northstar', version: '1' }, reason: 'missing-entry' },
    ]);
  });

  it('reports head location for moved preexisting incompatibility without classifying it as new', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'moved-preexisting-incompatibility');
    expect(entry).toBeDefined();
    const result = findBrowserSupportRegressions(entry!.input);
    expect(result.newIncompatibilities).toEqual([]);
    expect(result.unchangedIncompatibilities).toMatchObject([
      {
        id: 'occ-grid',
        feature: 'css.grid',
        target: { browser: 'northstar', version: '1' },
        source: {
          repository: 'synth-repo',
          revision: 'rev-head',
          path: 'src/layout.css',
          line: 44,
        },
        change: 'unchanged',
      },
    ]);
  });

  it('produces one miss and one extra when an independent label is changed', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'introduced-unsupported-feature');
    expect(entry).toBeDefined();
    const actual = observeNew(entry!.id, findBrowserSupportRegressions(entry!.input));
    const changedLabel = entry!.expected.newIncompatibilities.map((item) => ({
      ...item,
      target: { browser: 'northstar', version: '1' },
    }));
    expect(scoreOneToOne(changedLabel, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });
  });
});
