import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import { correlateCloneBlocks, type ClonePair } from '../src/clone-block-evidence.js';
import type { JsonEvidenceOrigin } from '../src/json-normalizer.js';
import type { TrustedToolProvenance } from '../src/sarif.js';

interface ExpectedBlock {
  readonly path: string;
  readonly start: number;
  readonly end: number;
  readonly overlapsChangedLines: boolean;
}

interface ExpectedDiagnostic {
  readonly code: 'duplicate-block';
  readonly first: ExpectedBlock;
  readonly second: ExpectedBlock;
}

interface CorpusCase {
  readonly id: string;
  readonly kind: 'clean' | 'seeded';
  readonly input: {
    readonly origin: JsonEvidenceOrigin;
    readonly pairs: readonly ClonePair[];
    readonly changedFiles: readonly ChangedFile[];
  };
  readonly expected: {
    readonly source: 'model' | 'static_tool';
    readonly evidenceLevel: 'model_inferred' | 'static_tool';
    readonly diagnostics: readonly ExpectedDiagnostic[];
  };
}

interface Corpus {
  readonly version: number;
  readonly provenance: TrustedToolProvenance;
  readonly cases: readonly CorpusCase[];
}

const REQUIRED_CASE_IDS = [
  'unrelated-old-clone',
  'one-sided-edit',
  'corrected-revision',
  'boundary-touch',
  'both-sides-edited',
  'caller-claimed-origin',
  'model-inferred-origin',
] as const;

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/clean-code-baseline-v1/corpus.json', import.meta.url),
);

function loadCorpus(): Corpus {
  return JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
}

function validateRequiredCases(cases: readonly CorpusCase[], requiredIds: readonly string[]): void {
  if (cases.length === 0) throw new Error('corpus must not be empty');
  const seen = new Set(cases.map((item) => item.id));
  if (seen.size !== cases.length) throw new Error('duplicate case id in corpus');
  const missing = requiredIds.filter((id) => !seen.has(id));
  if (missing.length > 0) throw new Error(`missing required cases: ${missing.join(', ')}`);
  const unexpected = [...seen].filter((id) => !requiredIds.includes(id));
  if (unexpected.length > 0) throw new Error(`unexpected cases: ${unexpected.join(', ')}`);
}

function diagnosticKey(caseId: string, diagnostic: ExpectedDiagnostic): string {
  return JSON.stringify([
    caseId,
    diagnostic.code,
    [
      diagnostic.first.path,
      diagnostic.first.start,
      diagnostic.first.end,
      diagnostic.first.overlapsChangedLines,
    ],
    [
      diagnostic.second.path,
      diagnostic.second.start,
      diagnostic.second.end,
      diagnostic.second.overlapsChangedLines,
    ],
  ]);
}

function matchOneToOne(expected: readonly string[], actual: readonly string[]) {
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
    precision: actual.length > 0 ? truePositives / actual.length : null,
    recall: expected.length > 0 ? truePositives / expected.length : null,
  };
}

describe('CleanCode baseline corpus v1', () => {
  it('runs correlateCloneBlocks across every labeled case and scores locations and origins', () => {
    const corpus = loadCorpus();
    expect(corpus.version).toBe(1);
    validateRequiredCases(corpus.cases, REQUIRED_CASE_IDS);

    const allExpected: string[] = [];
    const allActual: string[] = [];
    let executedChecked = 0;
    let nonExecutedChecked = 0;

    for (const item of corpus.cases) {
      const result = correlateCloneBlocks(
        item.input.pairs,
        item.input.changedFiles,
        corpus.provenance,
        item.input.origin,
      );

      expect(result.tool, item.id).toEqual({
        name: 'jscpd',
        version: corpus.provenance.toolVersion,
        tier: 0,
      });
      expect(result.source, item.id).toBe(item.expected.source);
      expect(result.evidenceLevel, item.id).toBe(item.expected.evidenceLevel);

      if (item.input.origin === 'executed') executedChecked++;
      else nonExecutedChecked++;

      const serialized = JSON.stringify(result);
      expect(serialized, item.id).not.toContain('raw-snippet-must-not-leak');
      expect(serialized, item.id).not.toContain('runtime_verified');

      const expectedKeys = item.expected.diagnostics.map((d) => diagnosticKey(item.id, d));
      const actualKeys = result.diagnostics.map((d) => diagnosticKey(item.id, d));
      const caseScore = matchOneToOne(expectedKeys, actualKeys);
      expect(caseScore.extras, `${item.id} extras`).toBe(0);
      expect(caseScore.misses, `${item.id} misses`).toBe(0);

      allExpected.push(...expectedKeys);
      allActual.push(...actualKeys);
    }

    const totalScore = matchOneToOne(allExpected, allActual);
    console.info('clean-code duplicate-block scores', totalScore, {
      cases: corpus.cases.length,
      executedChecked,
      nonExecutedChecked,
    });

    expect(totalScore).toEqual({
      truePositives: 6,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect({ executedChecked, nonExecutedChecked }).toEqual({
      executedChecked: 5,
      nonExecutedChecked: 2,
    });
  });

  it('rejects missing cases and detects a changed label as an extra and a miss', () => {
    const corpus = loadCorpus();
    expect(() =>
      validateRequiredCases(
        corpus.cases.filter((item) => item.id !== 'boundary-touch'),
        REQUIRED_CASE_IDS,
      ),
    ).toThrow('missing required cases: boundary-touch');
    expect(() => validateRequiredCases([], REQUIRED_CASE_IDS)).toThrow('corpus must not be empty');

    const actualKeys: string[] = [];
    const expectedKeys: string[] = [];
    for (const item of corpus.cases) {
      const result = correlateCloneBlocks(
        item.input.pairs,
        item.input.changedFiles,
        corpus.provenance,
        item.input.origin,
      );
      actualKeys.push(...result.diagnostics.map((d) => diagnosticKey(item.id, d)));
      expectedKeys.push(...item.expected.diagnostics.map((d) => diagnosticKey(item.id, d)));
    }

    const altered = [...expectedKeys];
    const targetIndex = altered.findIndex((key) => key.includes('one-sided-edit'));
    expect(targetIndex).toBeGreaterThanOrEqual(0);
    altered[targetIndex] = diagnosticKey('one-sided-edit', {
      code: 'duplicate-block',
      first: {
        path: 'src/billing/invoice.ts',
        start: 10,
        end: 25,
        overlapsChangedLines: false,
      },
      second: {
        path: 'src/billing/receipt.ts',
        start: 40,
        end: 55,
        overlapsChangedLines: false,
      },
    });

    expect(matchOneToOne(altered, actualKeys)).toEqual({
      truePositives: 5,
      extras: 1,
      misses: 1,
      precision: 5 / 6,
      recall: 5 / 6,
    });
  });

  it('does not let a correct location conceal excessive evidence strength', () => {
    const corpus = loadCorpus();
    const claimed = corpus.cases.find((item) => item.id === 'caller-claimed-origin');
    expect(claimed).toBeDefined();
    const result = correlateCloneBlocks(
      claimed!.input.pairs,
      claimed!.input.changedFiles,
      corpus.provenance,
      claimed!.input.origin,
    );

    const locationMatch = matchOneToOne(
      claimed!.expected.diagnostics.map((d) => diagnosticKey(claimed!.id, d)),
      result.diagnostics.map((d) => diagnosticKey(claimed!.id, d)),
    );
    expect(locationMatch).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(result.source).not.toBe('static_tool');
    expect(result.evidenceLevel).not.toBe('static_tool');
    expect(result.source).toBe('model');
    expect(result.evidenceLevel).toBe('model_inferred');
  });
});
