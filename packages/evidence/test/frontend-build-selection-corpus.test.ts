import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeCheckAnnotations } from '../src/check-annotations.js';
import { projectFrontendBuildAnnotations } from '../src/frontend-build-annotations.js';
import type { CheckAnnotationSnapshot } from '../src/check-annotation-ingestion.js';

interface Label {
  appId: number;
  checkRunId: number;
  severity: string;
  path: string;
  startLine: number;
  endLine: number;
  change: string;
}

interface CorpusCase {
  id: string;
  coverage: 'complete' | 'missing' | 'incomplete';
  selectedRuns: Array<{ appId: number; checkRunId: number }>;
  changedFiles: Array<{ path: string; lines: Array<{ start: number; end: number }> }>;
  runs: Array<{ appId: number; checkRunId: number; annotations: unknown[] }>;
  uploads?: Array<{ annotations: unknown[] }>;
  expectedLabels: Label[];
  unresolvedCount: number;
  unavailable?: string;
}

const corpus = JSON.parse(
  readFileSync(
    resolve(
      process.cwd(),
      '../../fixtures/evaluation/frontend-build-selection-corpus-v1/corpus.json',
    ),
    'utf8',
  ),
) as { version: number; scope: CheckAnnotationSnapshot['scope']; cases: CorpusCase[] };

function provenance(appId: number, checkRunId: number) {
  return { appId, checkRunId, toolName: 'tsc', toolVersion: '5.9', tier: 0 as const };
}

function evaluate(item: CorpusCase) {
  const snapshot: CheckAnnotationSnapshot = {
    scope: corpus.scope,
    complete: true,
    runs: item.runs.map((run) => ({
      ...corpus.scope,
      provenance: provenance(run.appId, run.checkRunId),
      annotations: run.annotations,
    })),
    uploads: (item.uploads ?? []).map((upload) => ({
      ...corpus.scope,
      evidence: normalizeCheckAnnotations(upload.annotations, provenance(90, 90)).evidence,
    })),
  };
  const projection = projectFrontendBuildAnnotations({
    snapshot,
    selectedRuns: item.selectedRuns,
    changedFiles: item.changedFiles,
    coverage: item.coverage,
  });
  return {
    projection,
    labels: projection.diagnostics.map(
      ({ appId, checkRunId, severity, path, startLine, endLine, change }) => ({
        appId,
        checkRunId,
        severity,
        path,
        startLine,
        endLine,
        change,
      }),
    ),
  };
}

function key(label: Label): string {
  return JSON.stringify([
    label.appId,
    label.checkRunId,
    label.severity,
    label.path,
    label.startLine,
    label.endLine,
    label.change,
  ]);
}

function compareOneToOne(expected: Label[], actual: Label[]) {
  const remaining = new Map<string, number>();
  for (const label of expected) remaining.set(key(label), (remaining.get(key(label)) ?? 0) + 1);
  let truePositives = 0;
  let falsePositives = 0;
  for (const label of actual) {
    const labelKey = key(label);
    const count = remaining.get(labelKey) ?? 0;
    if (count > 0) {
      truePositives++;
      remaining.set(labelKey, count - 1);
    } else falsePositives++;
  }
  const misses = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

describe('frontend build selection evaluation corpus', () => {
  it('covers the exact case inventory and preserves each independently authored label', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'incomplete-coverage-with-ambiguous-annotation',
      'missing-coverage-unavailable',
      'selected-clean-run',
      'selected-multiline-crossed-identities',
    ]);

    const results = corpus.cases.map((item) => {
      const actual = evaluate(item);
      expect(actual.projection.unresolvedCount).toBe(item.unresolvedCount);
      expect(compareOneToOne(item.expectedLabels, actual.labels)).toMatchObject({
        truePositives: item.expectedLabels.length,
        falsePositives: 0,
        misses: 0,
      });
      if (item.unavailable) {
        expect(item.unavailable).toBe('missing_coverage');
        expect(actual.projection.card).toBe('No frontend build checks selected.');
      }
      if (item.id === 'incomplete-coverage-with-ambiguous-annotation') {
        expect(actual.projection.card).toBe('Frontend build coverage is incomplete.');
        expect(actual.projection.summary).toContain('incomplete');
      }
      if (item.id === 'selected-clean-run') {
        expect(actual.projection.card).toBe(
          'Frontend build checks ran; no diagnostics were observed.',
        );
      }
      return { item, actual };
    });

    const expected = results.flatMap(({ item }) => item.expectedLabels);
    const actual = results.flatMap(({ actual: result }) => result.labels);
    expect(compareOneToOne(expected, actual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(results.filter(({ item }) => item.unavailable).map(({ item }) => item.id)).toEqual([
      'missing-coverage-unavailable',
    ]);
    expect(results.filter(({ item }) => item.id === 'selected-clean-run')).toHaveLength(1);
  });

  it('does not let one duplicate observation satisfy two independently authored labels', () => {
    const labels: Label[] = [
      {
        appId: 11,
        checkRunId: 7,
        severity: 'high',
        path: 'src/page.tsx',
        startLine: 4,
        endLine: 9,
        change: 'changed_line',
      },
      {
        appId: 11,
        checkRunId: 7,
        severity: 'high',
        path: 'src/page.tsx',
        startLine: 4,
        endLine: 9,
        change: 'changed_line',
      },
    ];
    expect(compareOneToOne(labels, [labels[0]!])).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 0.5,
    });
  });
});
