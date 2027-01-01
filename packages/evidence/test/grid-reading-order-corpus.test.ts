import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evaluateAriaGridIndexOrder,
  type AriaGridIndexObservation,
} from '../src/aria-grid-index-order.js';

interface ExpectedFinding {
  readonly gridId: string;
  readonly rowId: string;
  readonly sourceOrder: number;
  readonly axis: string;
  readonly rule: string;
  readonly mapping: 'mapped' | 'unmapped';
  readonly wcag: readonly string[];
  readonly location: { readonly path: string; readonly line: number; readonly column?: number };
}
interface CorpusCase {
  readonly id: string;
  readonly clean: boolean;
  readonly changedFiles: Parameters<typeof evaluateAriaGridIndexOrder>[3];
  readonly observations: readonly AriaGridIndexObservation[];
  readonly expectedFindings: readonly ExpectedFinding[];
  readonly expectedUncertain: number;
  readonly expectedUnchanged: number;
}
interface Corpus {
  readonly provenance: Parameters<typeof evaluateAriaGridIndexOrder>[0];
  readonly mappings: Parameters<typeof evaluateAriaGridIndexOrder>[1];
  readonly cases: readonly CorpusCase[];
}

const corpusPath = resolve(
  process.cwd(),
  '../../fixtures/evaluation/grid-reading-order-v1/corpus.json',
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
const position = (value: { location: ExpectedFinding['location'] }) =>
  `${value.location.path}:${value.location.line}:${value.location.column ?? ''}`;
const label = (finding: ExpectedFinding) =>
  [
    position(finding),
    finding.axis,
    finding.gridId,
    finding.rowId,
    finding.sourceOrder,
    finding.rule,
    finding.mapping,
    finding.wcag.join(','),
  ].join('|');

const backwards = (left: readonly [number, number], right: readonly [number, number]) =>
  right[1] < left[0];
const end = (index: number, span: number | undefined) => index + (span ?? 1) - 1;
function attributedAxes(observations: readonly AriaGridIndexObservation[]): ReadonlySet<string> {
  const implicated = new Set<string>();
  const grids = new Map<string, AriaGridIndexObservation[]>();
  for (const item of observations) {
    if (item.gridId === null || item.rowId === null || item.dynamic) continue;
    const group = grids.get(item.gridId) ?? [];
    group.push(item);
    grids.set(item.gridId, group);
  }
  for (const cells of grids.values()) {
    const rows = new Map<string, AriaGridIndexObservation[]>();
    for (const item of cells) {
      if (item.rowIndex === undefined) continue;
      const group = rows.get(item.rowId!) ?? [];
      group.push(item);
      rows.set(item.rowId!, group);
    }
    const rowRecords = [...rows.entries()]
      .flatMap(([, items]) => {
        const first = items[0]!;
        if (
          items.some((item) => item.rowIndex !== first.rowIndex || item.rowSpan !== first.rowSpan)
        )
          return [];
        return [
          {
            items,
            order: Math.min(...items.map((item) => item.sourceOrder)),
            range: [first.rowIndex!, end(first.rowIndex!, first.rowSpan)] as const,
          },
        ];
      })
      .sort((a, b) => a.order - b.order);
    for (let i = 1; i < rowRecords.length; i++) {
      const previous = rowRecords[i - 1]!;
      const current = rowRecords[i]!;
      if (backwards(previous.range, current.range))
        for (const item of [...previous.items, ...current.items])
          implicated.add(`${position(item)}|row`);
    }
    const byRow = new Map<string, AriaGridIndexObservation[]>();
    for (const item of cells) {
      if (item.columnIndex === undefined) continue;
      const key = item.rowId!;
      const group = byRow.get(key) ?? [];
      group.push(item);
      byRow.set(key, group);
    }
    for (const rowCells of byRow.values()) {
      rowCells.sort((a, b) => a.sourceOrder - b.sourceOrder);
      for (let i = 1; i < rowCells.length; i++) {
        const previous = rowCells[i - 1]!;
        const current = rowCells[i]!;
        if (
          backwards(
            [previous.columnIndex!, end(previous.columnIndex!, previous.columnSpan)],
            [current.columnIndex!, end(current.columnIndex!, current.columnSpan)],
          )
        ) {
          implicated.add(`${position(previous)}|column`);
          implicated.add(`${position(current)}|column`);
        }
      }
    }
  }
  return implicated;
}

describe('AccessFirst grid reading order corpus', () => {
  it('matches exact findings one to one by axis, owner, source position and mapping', () => {
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let cleanFalsePositives = 0;
    let cleanCases = 0;

    for (const testCase of corpus.cases) {
      const result = evaluateAriaGridIndexOrder(
        corpus.provenance,
        corpus.mappings,
        testCase.observations,
        testCase.changedFiles,
      );
      expect(result.uncertain, testCase.id).toBe(testCase.expectedUncertain);
      expect(result.unchanged, testCase.id).toBe(testCase.expectedUnchanged);

      const observationByPosition = new Map(
        testCase.observations.map((observation) => [position(observation), observation]),
      );
      const axes = attributedAxes(testCase.observations);
      const actual = result.diagnostics.flatMap((diagnostic) => {
        const observation = observationByPosition.get(position(diagnostic));
        expect(
          observation,
          `${testCase.id}: diagnostic must resolve to its own source observation`,
        ).toBeDefined();
        const implicated = ['row', 'column'].filter((axis) =>
          axes.has(`${position(diagnostic)}|${axis}`),
        );
        const findings = implicated.length ? implicated : ['unexpected'];
        return findings.map((axis) => ({
          gridId: observation!.gridId ?? 'unresolved',
          rowId: observation!.rowId ?? 'unresolved',
          sourceOrder: observation!.sourceOrder,
          axis,
          rule: diagnostic.rule,
          location: diagnostic.location,
          mapping: diagnostic.mapping,
          wcag: diagnostic.wcag,
        }));
      });
      const remaining = new Map<string, number>();
      for (const finding of testCase.expectedFindings) {
        const key = label(finding);
        remaining.set(key, (remaining.get(key) ?? 0) + 1);
      }
      let caseExtras = 0;
      for (const finding of actual) {
        const key = label(finding);
        const count = remaining.get(key) ?? 0;
        if (count > 0) {
          truePositives++;
          remaining.set(key, count - 1);
        } else {
          extras++;
          caseExtras++;
        }
      }
      for (const count of remaining.values()) misses += count;
      if (testCase.clean) {
        cleanCases++;
        cleanFalsePositives += caseExtras;
      }
    }

    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    const cleanFalsePositiveRate = cleanFalsePositives / cleanCases;
    expect({ truePositives, extras, misses }).toEqual({ truePositives: 8, extras: 0, misses: 0 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
    expect(cleanFalsePositives).toBe(0);
    expect(cleanFalsePositiveRate).toBe(0);
  });
});
