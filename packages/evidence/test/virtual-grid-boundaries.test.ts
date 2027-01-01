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

type Label = AriaRuleDiagnostic & { dimension: 'row' | 'column' | 'both' };
type CorpusCase = {
  id: string;
  grids: AriaGridDimensions[];
  changedFiles: Parameters<typeof evaluateAriaGridCoordinateRanges>[4];
  observations: AriaGridCellObservation[];
  expected: Label[];
  expectedInconclusive: number;
  expectedUnchanged: number;
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/virtual-grid-boundaries-v1/corpus.json', import.meta.url),
);
const diagnosticKey = (diagnostic: Label) =>
  JSON.stringify([
    diagnostic.rule,
    diagnostic.location,
    diagnostic.dimension,
    diagnostic.mapping,
    diagnostic.findingType ?? null,
    diagnostic.wcag,
    diagnostic.evidenceLevel,
    diagnostic.evidence,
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

function dimensionFor(
  observation: AriaGridCellObservation,
  grids: readonly AriaGridDimensions[],
): Label['dimension'] {
  const grid = grids.find((item) => item.id === observation.gridId);
  if (!grid) throw new Error('diagnostic has no resolved grid');
  const rowOut =
    grid.rowCount !== -1 &&
    observation.rowIndex !== undefined &&
    observation.rowIndex + (observation.rowSpan ?? 1) - 1 > grid.rowCount;
  const columnOut =
    grid.columnCount !== -1 &&
    observation.columnIndex !== undefined &&
    observation.columnIndex + (observation.columnSpan ?? 1) - 1 > grid.columnCount;
  return rowOut && columnOut ? 'both' : rowOut ? 'row' : 'column';
}

describe('virtual grid boundary evaluation corpus v1', () => {
  it('replays labeled findings one to one, including axis attribution', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      provenance: AriaExecutionProvenance;
      mappings: { version: string; rules: AriaRuleMapping[] };
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual(['virtual-grid-span-boundaries']);

    const expected: string[] = [];
    const actual: string[] = [];
    for (const item of corpus.cases) {
      const result = evaluateAriaGridCoordinateRanges(
        corpus.provenance,
        corpus.mappings,
        item.grids,
        item.observations,
        item.changedFiles,
      );
      const actualLabels = result.diagnostics.map((diagnostic) => {
        const observation = item.observations.find(
          (candidate) =>
            candidate.rule === diagnostic.rule &&
            candidate.location.path === diagnostic.location.path &&
            candidate.location.line === diagnostic.location.line,
        );
        expect(observation, 'diagnostic must retain its source observation').toBeDefined();
        return { ...diagnostic, dimension: dimensionFor(observation!, item.grids) };
      });
      expect(actualLabels, item.id).toEqual(item.expected);
      expect(result.inconclusive, item.id).toBe(item.expectedInconclusive);
      expect(result.unchanged, item.id).toBe(item.expectedUnchanged);
      expected.push(...item.expected.map(diagnosticKey));
      actual.push(...actualLabels.map(diagnosticKey));
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    // Keep the finding count fixed while moving a label to another source/axis.
    const alternatePlacements = [...expected];
    const moved = JSON.parse(alternatePlacements[0]!) as unknown[];
    moved[1] = { path: 'src/orders-grid.tsx', line: 11 };
    moved[2] = 'column';
    alternatePlacements[0] = JSON.stringify(moved);
    expect(alternatePlacements).toHaveLength(actual.length);
    expect(score(alternatePlacements, actual)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });
});
