import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareDbtSourceFreshness,
  type DbtFreshnessField,
  type DbtSourceFreshnessDiagnostic,
  type DbtSourceFreshnessFinding,
  type DbtSourceFreshnessManifest,
} from '../src/dbt-source-freshness.js';

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly base: DbtSourceFreshnessManifest;
  readonly head: DbtSourceFreshnessManifest;
}

interface CorpusFile {
  readonly schemaVersion: number;
  readonly corpusId: string;
  readonly agentId: string;
  readonly checkerVersion: string;
  readonly cases: readonly CorpusCase[];
}

interface ExpectedFinding {
  readonly code: DbtSourceFreshnessFinding['code'];
  readonly source_id: string;
  readonly field: DbtFreshnessField;
  readonly base_minutes: number;
  readonly head_minutes: number | null;
}

interface ExpectedDiagnostic {
  readonly code: DbtSourceFreshnessDiagnostic['code'];
  readonly source_id: string;
  readonly side: DbtSourceFreshnessDiagnostic['side'];
  readonly field?: DbtFreshnessField;
  readonly reason: DbtSourceFreshnessDiagnostic['reason'];
}

interface LabelCase {
  readonly id: string;
  readonly scored: boolean;
  readonly findings: readonly ExpectedFinding[];
  readonly diagnostics: readonly ExpectedDiagnostic[];
}

interface LabelsFile {
  readonly schemaVersion: number;
  readonly corpusId: string;
  readonly cases: readonly LabelCase[];
}

interface ComputedCaseResult {
  readonly id: string;
  readonly findings: readonly ExpectedFinding[];
  readonly diagnostics: readonly ExpectedDiagnostic[];
}

interface ScoreSummary {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precision: number | null;
  readonly recall: number | null;
  readonly unscoredCases: readonly string[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/source-freshness-corpus-v1/corpus.json', import.meta.url),
);
const labelsPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/source-freshness-corpus-v1/labels.json', import.meta.url),
);

const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusFile;
const labels = JSON.parse(readFileSync(labelsPath, 'utf8')) as LabelsFile;

function indexByCaseId<T extends { readonly id: string }>(
  items: readonly T[],
  sourceName: string,
): Map<string, T> {
  const index = new Map<string, T>();
  for (const item of items) {
    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      throw new Error(`missing case id in ${sourceName}`);
    }
    if (index.has(item.id)) {
      throw new Error(`duplicate case id in ${sourceName}: ${item.id}`);
    }
    index.set(item.id, item);
  }
  return index;
}

function findingKey(finding: ExpectedFinding): string {
  return JSON.stringify([
    finding.source_id,
    finding.field,
    finding.code,
    finding.base_minutes,
    finding.head_minutes,
  ]);
}

function scoreCorpus(
  expectedCases: readonly LabelCase[],
  computedCases: readonly ComputedCaseResult[],
): ScoreSummary {
  const expectedById = indexByCaseId(expectedCases, 'labels');
  const computedById = indexByCaseId(computedCases, 'computed');

  for (const id of expectedById.keys()) {
    if (!computedById.has(id)) {
      throw new Error(`missing computed case id: ${id}`);
    }
  }
  for (const id of computedById.keys()) {
    if (!expectedById.has(id)) {
      throw new Error(`missing label case id: ${id}`);
    }
  }

  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  const unscoredCases: string[] = [];

  for (const [id, expectedCase] of expectedById) {
    if (!expectedCase.scored) {
      unscoredCases.push(id);
      continue;
    }

    const computedCase = computedById.get(id)!;
    const remaining = new Map<string, number>();
    for (const finding of expectedCase.findings) {
      const key = findingKey(finding);
      remaining.set(key, (remaining.get(key) ?? 0) + 1);
    }

    for (const observed of computedCase.findings) {
      const key = findingKey(observed);
      const count = remaining.get(key) ?? 0;
      if (count > 0) {
        truePositives++;
        if (count === 1) remaining.delete(key);
        else remaining.set(key, count - 1);
      } else {
        falsePositives++;
      }
    }

    for (const count of remaining.values()) {
      falseNegatives += count;
    }
  }

  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
    unscoredCases: unscoredCases.sort(),
  };
}

function replayCorpus(): ComputedCaseResult[] {
  return corpus.cases.map((fixture) => {
    const result = compareDbtSourceFreshness({ base: fixture.base, head: fixture.head });
    expect(result.validatorVersion, fixture.id).toBe(corpus.checkerVersion);
    expect(result.evidenceLevel, fixture.id).toBe('model_inferred');
    return {
      id: fixture.id,
      findings: result.findings.map(
        ({ code, source_id, field, base_minutes, head_minutes }): ExpectedFinding => ({
          code,
          source_id,
          field,
          base_minutes,
          head_minutes,
        }),
      ),
      diagnostics: result.diagnostics.map(
        ({ code, source_id, side, field, reason }): ExpectedDiagnostic => ({
          code,
          source_id,
          side,
          ...(field === undefined ? {} : { field }),
          reason,
        }),
      ),
    };
  });
}

describe('DataSteward dbt source freshness evaluation corpus v1', () => {
  it('replays every versioned fixture, keeps unavailable metadata distinct, and scores exact matches once each', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(labels.schemaVersion).toBe(1);
    expect(labels.corpusId).toBe(corpus.corpusId);

    const expectedById = indexByCaseId(labels.cases, 'labels.json');
    const computedCases = replayCorpus();
    const computedById = indexByCaseId(computedCases, 'computed');

    expect([...computedById.keys()].sort()).toEqual(
      [
        'corrected-revision-clean',
        'equivalent-units-clean',
        'explicit-clearing',
        'independent-clean-changes',
        'mixed-packages-warn-removed-error-relaxed',
        'unavailable-inherited-metadata',
      ].sort(),
    );

    for (const [id, expectedCase] of expectedById) {
      const computedCase = computedById.get(id)!;
      expect(computedCase.findings, `${id}: findings`).toEqual(expectedCase.findings);
      expect(computedCase.diagnostics, `${id}: diagnostics`).toEqual(expectedCase.diagnostics);
    }

    const unavailable = computedById.get('unavailable-inherited-metadata')!;
    expect(unavailable.findings).toEqual([]);
    expect(unavailable.diagnostics).toHaveLength(3);

    const summary = scoreCorpus(labels.cases, computedCases);
    console.info('DataSteward source freshness corpus scores', summary);
    expect(summary).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      unscoredCases: ['unavailable-inherited-metadata'],
    });
  });

  it('detects wrong labels in source, severity channel, or finding code', () => {
    const computedCases = replayCorpus();

    const wrongSourceLabels: LabelCase[] = labels.cases.map((item) =>
      item.id === 'mixed-packages-warn-removed-error-relaxed'
        ? {
            ...item,
            findings: item.findings.map((finding, index) =>
              index === 0 ? { ...finding, source_id: 'source.analytics.raw.orders' } : finding,
            ),
          }
        : item,
    );
    expect(scoreCorpus(wrongSourceLabels, computedCases)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.75,
      recall: 0.75,
      unscoredCases: ['unavailable-inherited-metadata'],
    });

    const wrongChannelLabels: LabelCase[] = labels.cases.map((item) =>
      item.id === 'mixed-packages-warn-removed-error-relaxed'
        ? {
            ...item,
            findings: item.findings.map((finding, index) =>
              index === 1 ? { ...finding, field: 'error_after' } : finding,
            ),
          }
        : item,
    );
    expect(scoreCorpus(wrongChannelLabels, computedCases)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.75,
      recall: 0.75,
      unscoredCases: ['unavailable-inherited-metadata'],
    });

    const wrongCodeLabels: LabelCase[] = labels.cases.map((item) =>
      item.id === 'mixed-packages-warn-removed-error-relaxed'
        ? {
            ...item,
            findings: item.findings.map((finding, index) =>
              index === 0 ? { ...finding, code: 'threshold-removed' } : finding,
            ),
          }
        : item,
    );
    expect(scoreCorpus(wrongCodeLabels, computedCases)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.75,
      recall: 0.75,
      unscoredCases: ['unavailable-inherited-metadata'],
    });
  });

  it('rejects duplicate findings when only one exact match is expected', () => {
    const computedCases = replayCorpus().map((item) =>
      item.id === 'mixed-packages-warn-removed-error-relaxed'
        ? { ...item, findings: [...item.findings, item.findings[0]!] }
        : item,
    );
    expect(scoreCorpus(labels.cases, computedCases)).toEqual({
      truePositives: 4,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 0.8,
      recall: 1,
      unscoredCases: ['unavailable-inherited-metadata'],
    });
  });

  it('rejects missing or repeated case IDs', () => {
    const computedCases = replayCorpus();

    expect(() => scoreCorpus(labels.cases.slice(1), computedCases)).toThrow(
      'missing label case id',
    );
    expect(() => scoreCorpus(labels.cases, computedCases.slice(1))).toThrow(
      'missing computed case id',
    );
    expect(() => scoreCorpus([...labels.cases, labels.cases[0]!], computedCases)).toThrow(
      'duplicate case id in labels',
    );
    expect(() => scoreCorpus(labels.cases, [...computedCases, computedCases[0]!])).toThrow(
      'duplicate case id in computed',
    );
    expect(() =>
      scoreCorpus([{ ...labels.cases[0]!, id: '' }, ...labels.cases.slice(1)], computedCases),
    ).toThrow('missing case id in labels');
  });
});
