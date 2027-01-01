import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  evaluateAriaGridCoordinateRanges,
  type AriaGridCellObservation,
  type AriaGridDimensions,
} from '../src/aria-grid-coordinate-ranges.js';
import type {
  AriaExecutionProvenance,
  AriaRuleDiagnostic,
  AriaRuleMapping,
} from '../src/aria-rule-evidence.js';
import type { ChangedFile } from '../src/changed-lines.js';

type ExpectedLabel = AriaRuleDiagnostic & { readonly gridId: string | null };

type CorpusCase = {
  readonly id: string;
  readonly provenance: AriaExecutionProvenance;
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
  readonly grids: readonly AriaGridDimensions[];
  readonly observations: readonly AriaGridCellObservation[];
  readonly changedFiles: readonly ChangedFile[];
  readonly expected: readonly ExpectedLabel[];
  readonly expectedInconclusive: number;
  readonly expectedUnchanged: number;
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/grid-span-corpus-v1/corpus.json', import.meta.url),
);

const siteKey = (rule: string, path: string, line: number) => JSON.stringify([rule, path, line]);

const labelKey = (label: ExpectedLabel) =>
  JSON.stringify([
    label.rule,
    label.location,
    label.gridId,
    label.mapping,
    label.findingType ?? null,
    label.wcag,
    label.evidenceLevel,
    label.evidence,
  ]);

function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('ARIA grid span corpus v1', () => {
  it('scores normalized grid cell spans one to one with rule, location and grid attribution', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(
      [
        'column-span-overflow',
        'corrected-head',
        'exact-boundary-spans',
        'row-span-overflow',
        'second-grid-different-dimensions',
        'unchanged-outside-diff',
        'unresolved-grid-ownership',
        'virtualized-unknown-totals',
      ].sort(),
    );

    const expected: string[] = [];
    const actual: string[] = [];
    for (const item of corpus.cases) {
      const gridBySite = new Map<string, string | null>();
      for (const observation of item.observations) {
        const key = siteKey(observation.rule, observation.location.path, observation.location.line);
        expect(gridBySite.has(key), `${item.id}: unique observation site ${key}`).toBe(false);
        gridBySite.set(key, observation.gridId);
      }

      const result = evaluateAriaGridCoordinateRanges(
        item.provenance,
        item.mappings,
        item.grids,
        item.observations,
        item.changedFiles,
      );
      expect(result.mappingVersion, item.id).toBe(item.mappings.version);
      expect(result.inconclusive, item.id).toBe(item.expectedInconclusive);
      expect(result.unchanged, item.id).toBe(item.expectedUnchanged);

      const attributed: ExpectedLabel[] = result.diagnostics.map((diagnostic) => {
        const key = siteKey(diagnostic.rule, diagnostic.location.path, diagnostic.location.line);
        expect(gridBySite.has(key), `${item.id}: attributed grid site ${key}`).toBe(true);
        return { ...diagnostic, gridId: gridBySite.get(key) ?? null };
      });
      expect(attributed, item.id).toEqual(item.expected);
      expected.push(...item.expected.map(labelKey));
      actual.push(...attributed.map(labelKey));
    }

    const metrics = score(expected, actual);
    console.info('AccessFirst grid span corpus scores', metrics);
    expect(metrics).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const changedLabel = [...expected];
    const secondGridExpected = corpus.cases.find(
      (item) => item.id === 'second-grid-different-dimensions',
    )?.expected[0];
    expect(secondGridExpected).toBeDefined();
    changedLabel[changedLabel.indexOf(labelKey(secondGridExpected!))] = labelKey({
      ...secondGridExpected!,
      gridId: 'primary-grid',
    });
    expect(score(changedLabel, actual)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
