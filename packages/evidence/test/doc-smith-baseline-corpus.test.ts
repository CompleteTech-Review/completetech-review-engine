import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  validateInternalDocLinks,
  type DocFile,
  type DocLink,
  type DocLinkDiagnosticCode,
} from '../src/internal-doc-links.js';

interface ExpectedLabel {
  readonly code: DocLinkDiagnosticCode;
  readonly sourcePath: string;
  readonly line: number;
  readonly destination: string;
}

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly input: {
    readonly files: readonly DocFile[];
    readonly links: readonly DocLink[];
  };
  readonly expected: readonly ExpectedLabel[];
}

interface Corpus {
  readonly version: number;
  readonly corpus: string;
  readonly cases: readonly CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/doc-smith-baseline-v1/corpus.json', import.meta.url),
);

const requiredCaseIds = [
  'moved-page',
  'stale-fragment',
  'fixed-revision',
  'duplicate-heading-suffix',
  'unavailable-anchor-inventory',
  'clean-unrelated',
];

function labelKey(label: ExpectedLabel): string {
  return JSON.stringify([label.code, label.sourcePath, label.line, label.destination]);
}

function projectDiagnostics(item: CorpusCase): ExpectedLabel[] {
  const result = validateInternalDocLinks(item.input);
  expect(result.evidenceLevel).toBe('static_tool');
  return result.diagnostics.map((diagnostic) => {
    const link = item.input.links[diagnostic.linkIndex];
    expect(link, `${item.id}: valid linkIndex ${diagnostic.linkIndex}`).toBeDefined();
    return {
      code: diagnostic.code,
      sourcePath: link!.sourcePath,
      line: link!.line,
      destination: link!.destination,
    };
  });
}

// Match complete diagnostics one to one as multisets, consuming each label at most once.
function score(actual: readonly ExpectedLabel[], expected: readonly ExpectedLabel[]) {
  const remaining = expected.map(labelKey);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(labelKey(observation));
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
    precision: truePositives + extras ? truePositives / (truePositives + extras) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.corpus).toBe('doc-smith-baseline-v1');
  expect(corpus.cases.length).toBeGreaterThan(0);
  const ids = corpus.cases.map((item) => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  for (const item of corpus.cases) {
    expect(item.id).toBeTruthy();
    expect(Array.isArray(item.expected)).toBe(true);
  }
  return corpus;
}

describe('DocSmith baseline corpus v1', () => {
  it('runs validateInternalDocLinks on every case and matches labels one to one', () => {
    const corpus = loadCorpus();
    const allActual: ExpectedLabel[] = [];
    const allExpected: ExpectedLabel[] = [];

    for (const item of corpus.cases) {
      const observed = projectDiagnostics(item);
      const caseScore = score(observed, item.expected);
      expect(caseScore.extras, `${item.id}: unexpected diagnostics`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing diagnostics`).toBe(0);
      allActual.push(...observed);
      allExpected.push(...item.expected);
    }

    const actionable = score(
      allActual.filter((item) => item.code !== 'unknown-anchors'),
      allExpected.filter((item) => item.code !== 'unknown-anchors'),
    );
    const unknown = score(
      allActual.filter((item) => item.code === 'unknown-anchors'),
      allExpected.filter((item) => item.code === 'unknown-anchors'),
    );

    console.info('actionable doc-link scores', actionable);
    console.info('unknown-anchors scores', unknown);

    expect(actionable).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknown).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects a changed label and counts duplicate diagnostics separately', () => {
    const corpus = loadCorpus();
    const moved = corpus.cases.find((item) => item.id === 'moved-page');
    expect(moved).toBeDefined();
    const observed = projectDiagnostics(moved!);
    expect(observed).toHaveLength(1);

    const changed = [{ ...moved!.expected[0]!, destination: 'guides/wrong.md#install' }];
    expect(score(observed, changed)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });

    const changedLine = [{ ...moved!.expected[0]!, line: 99 }];
    expect(score(observed, changedLine)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });

    expect(score([...observed, ...observed], moved!.expected)).toMatchObject({
      truePositives: 1,
      extras: 1,
      misses: 0,
    });
  });

  it('rejects a missing required case ID', () => {
    const corpus = loadCorpus();
    const ids = corpus.cases.filter((item) => item.id !== 'stale-fragment').map((item) => item.id);
    expect([...ids].sort()).not.toEqual([...requiredCaseIds].sort());
  });
});
