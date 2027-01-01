import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ARIA_TREE_SIBLING_SET_SIZE_MAX_ITEMS,
  detectAriaTreeSiblingSetSizeConflicts,
  type AriaTreeParent,
  type AriaTreeSiblingSetSizeDiagnostic,
  type AriaTreeSiblingSetSizeItem,
} from '../src/aria-tree-sibling-set-size.js';
import { indexChangedLines, matchChange, type ChangedFile } from '../src/changed-lines.js';
import type { AriaExecutionProvenance, AriaRuleMapping } from '../src/aria-rule-evidence.js';

interface ExpectedLabel {
  documentId: string;
  treeId: string | null;
  parent: AriaTreeParent;
  itemId: string;
  path: string;
  line: number;
  column?: number;
  rule: string;
  mapping: 'mapped' | 'unmapped';
  wcag: string[];
  change: 'changed_line' | 'changed_file' | 'unchanged_file';
  diagnostic: boolean;
}

interface CorpusCase {
  id: string;
  rule: string;
  changedFiles: ChangedFile[];
  items: AriaTreeSiblingSetSizeItem[];
  expectedLabels: ExpectedLabel[];
  expectedUncertain: number;
  expectedUnchanged: number;
  expectedIncompleteGroups: number;
}

interface Corpus {
  version: number;
  provenance: AriaExecutionProvenance;
  mappings: { version: string; rules: AriaRuleMapping[] };
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/aria-tree-sibling-set-size-v1/corpus.json',
    import.meta.url,
  ),
);

const provenance: AriaExecutionProvenance = {
  status: 'executed',
  tool: 'access-lint',
  toolVersion: '2.1.0',
};
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: 'access-lint',
      toolVersion: '2.1.0',
      rule: 'aria/treeitem-setsize-consistent',
      findingType: 'aria' as const,
      wcag: ['1.3.1', '4.1.2'],
    },
  ],
};
const rule = 'aria/treeitem-setsize-consistent';
const allChanged = (path = 'src/tree.tsx'): ChangedFile[] => [
  { path, lines: [{ start: 1, end: 200 }] },
];
const item = (
  itemId: string,
  setSize: number | null,
  overrides: Partial<AriaTreeSiblingSetSizeItem> = {},
): AriaTreeSiblingSetSizeItem => ({
  documentId: 'doc-a',
  treeId: 'tree-a',
  parent: { kind: 'root' },
  itemId,
  setSize,
  dynamic: false,
  complete: true,
  location: { path: 'src/tree.tsx', line: itemId === 'a' ? 4 : itemId === 'b' ? 8 : 12 },
  ...overrides,
});

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

function diagnosticLabel(diagnostic: AriaTreeSiblingSetSizeDiagnostic) {
  return {
    documentId: diagnostic.documentId,
    treeId: diagnostic.treeId,
    parent: diagnostic.parent,
    itemId: diagnostic.itemId,
    path: diagnostic.location.path,
    line: diagnostic.location.line,
    ...(diagnostic.location.column === undefined ? {} : { column: diagnostic.location.column }),
    rule: diagnostic.rule,
    mapping: diagnostic.mapping,
    ...(diagnostic.findingType === undefined ? {} : { findingType: diagnostic.findingType }),
    wcag: diagnostic.wcag,
    evidenceLevel: diagnostic.evidenceLevel,
    evidence: diagnostic.evidence,
  };
}

function expectedDiagnosticLabel(expected: ExpectedLabel) {
  return {
    documentId: expected.documentId,
    treeId: expected.treeId,
    parent: expected.parent,
    itemId: expected.itemId,
    path: expected.path,
    line: expected.line,
    ...(expected.column === undefined ? {} : { column: expected.column }),
    rule: expected.rule,
    mapping: expected.mapping,
    ...(expected.mapping === 'mapped' ? { findingType: 'aria' } : {}),
    wcag: expected.wcag,
    evidenceLevel: 'static_tool',
    evidence: { source: 'static_tool', tier: 0 },
  };
}

function score(
  actual: readonly AriaTreeSiblingSetSizeDiagnostic[],
  expected: readonly ExpectedLabel[],
) {
  const remaining = expected.filter((entry) => entry.diagnostic).map(expectedDiagnosticLabel);
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex(
      (candidate) => canonical(candidate) === canonical(diagnosticLabel(diagnostic)),
    );
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const expectedCount = expected.filter((entry) => entry.diagnostic).length;
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expectedCount ? truePositives / expectedCount : null,
  };
}

describe('ARIA tree sibling set-size conflicts', () => {
  it('detects conflicting positive aria-setsize declarations among siblings with stable witnesses', () => {
    const result = detectAriaTreeSiblingSetSizeConflicts(
      provenance,
      mappings,
      rule,
      [item('b', 5), item('a', 4)],
      allChanged(),
    );
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics[0]).toMatchObject({
      mapping: 'mapped',
      findingType: 'aria',
      wcag: ['1.3.1', '4.1.2'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
      documentId: 'doc-a',
      treeId: 'tree-a',
      parent: { kind: 'root' },
      itemId: 'a',
      setSize: 4,
      declaredSizes: [4, 5],
      change: 'changed_line',
      witnesses: [
        { itemId: 'a', setSize: 4, location: { path: 'src/tree.tsx', line: 4 } },
        { itemId: 'b', setSize: 5, location: { path: 'src/tree.tsx', line: 8 } },
      ],
    });
    expect(result.diagnostics[1]).toMatchObject({
      itemId: 'b',
      setSize: 5,
      declaredSizes: [4, 5],
    });
    expect(result.uncertain).toBe(0);
    expect(result.unchanged).toBe(0);
  });

  it('keeps documents, trees, root items, and child parent groups independent', () => {
    const result = detectAriaTreeSiblingSetSizeConflicts(
      provenance,
      mappings,
      rule,
      [
        item('a', 3, { parent: { kind: 'root' } }),
        item('b', 5, { parent: { kind: 'parent', id: 'root' } }),
        item('c', 7, { treeId: 'tree-b', parent: { kind: 'root' } }),
        item('d', 9, { documentId: 'doc-b', parent: { kind: 'root' } }),
        item('e', 4, { parent: { kind: 'parent', id: 'folder-1' } }),
        item('f', 4, { parent: { kind: 'parent', id: 'folder-1' } }),
      ],
      allChanged(),
    );
    expect(result.diagnostics).toHaveLength(0);
    expect(result.uncertain).toBe(0);
  });

  it('allows virtualized subsets with fewer visible nodes than declared size and reports incomplete conflicts', () => {
    const clean = detectAriaTreeSiblingSetSizeConflicts(
      provenance,
      mappings,
      rule,
      [item('a', 100, { complete: false }), item('b', 100, { complete: false })],
      allChanged(),
    );
    expect(clean.diagnostics).toHaveLength(0);
    expect(clean.incompleteGroups).toBe(1);

    const conflict = detectAriaTreeSiblingSetSizeConflicts(
      provenance,
      mappings,
      rule,
      [item('a', 100, { complete: false }), item('b', 101, { complete: false })],
      allChanged(),
    );
    expect(conflict.diagnostics).toHaveLength(2);
    expect(conflict.incompleteGroups).toBe(1);
  });

  it('collapses repeated observations of one item and keeps the earliest location', () => {
    const result = detectAriaTreeSiblingSetSizeConflicts(
      provenance,
      mappings,
      rule,
      [
        item('a', 4, { location: { path: 'src/tree.tsx', line: 20 } }),
        item('a', 4, { location: { path: 'src/tree.tsx', line: 6 } }),
        item('b', 5, { location: { path: 'src/tree.tsx', line: 10 } }),
      ],
      allChanged(),
    );
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics[0]).toMatchObject({
      itemId: 'a',
      location: { path: 'src/tree.tsx', line: 6 },
    });
    expect(result.diagnostics[0]!.witnesses).toHaveLength(2);
  });

  it('reports diagnostics only on changed lines and tracks unchanged conflict witnesses', () => {
    const result = detectAriaTreeSiblingSetSizeConflicts(
      provenance,
      mappings,
      rule,
      [item('a', 4), item('b', 5)],
      [{ path: 'src/tree.tsx', lines: [{ start: 4, end: 4 }] }],
    );
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      itemId: 'a',
      location: { path: 'src/tree.tsx', line: 4 },
    });
    expect(result.unchanged).toBe(1);
  });

  it('treats unknown size, dynamic values, and unresolved ownership as uncertain', () => {
    const result = detectAriaTreeSiblingSetSizeConflicts(
      provenance,
      mappings,
      rule,
      [
        item('u1', -1),
        item('u2', null),
        item('u3', 4, { dynamic: true }),
        item('u4', 4, { treeId: null }),
        item('u5', 4, { parent: { kind: 'unresolved' } }),
        item('u5', 4, { parent: { kind: 'unresolved' } }),
        item('a', 4),
      ],
      allChanged(),
    );
    expect(result.diagnostics).toHaveLength(0);
    expect(result.uncertain).toBe(5);
  });

  it('keeps missing rule mappings explicitly unmapped with empty WCAG criteria', () => {
    const result = detectAriaTreeSiblingSetSizeConflicts(
      provenance,
      { version: '2026.1', rules: [] },
      rule,
      [item('a', 4), item('b', 5)],
      allChanged(),
    );
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics[0]).toMatchObject({ mapping: 'unmapped', wcag: [] });
    expect(result.diagnostics[0]!.findingType).toBeUndefined();
  });

  it('rejects malformed, contradictory, sparse, oversized, and traversing inputs', () => {
    const call = (items: unknown, files: ChangedFile[] = allChanged()) =>
      detectAriaTreeSiblingSetSizeConflicts(
        provenance,
        mappings,
        rule,
        items as AriaTreeSiblingSetSizeItem[],
        files,
      );

    expect(() => call([item('a', 0)])).toThrow('invalid normalized input');
    expect(() => call([item('a', -2)])).toThrow('invalid normalized input');
    expect(() => call([item('a', 2.5)])).toThrow('invalid normalized input');
    expect(() =>
      call([item('a', 4), item('a', 5, { location: { path: 'src/tree.tsx', line: 9 } })]),
    ).toThrow('invalid normalized input');
    expect(() => call([item('a', 4, { location: { path: '../private.ts', line: 2 } })])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      call([item('a', 4, { parent: { kind: 'root', id: 'bad' } as AriaTreeParent })]),
    ).toThrow('invalid normalized input');
    const sparse = new Array(1);
    expect(() => call(sparse)).toThrow('invalid normalized input');
    expect(() =>
      call(new Array(ARIA_TREE_SIBLING_SET_SIZE_MAX_ITEMS + 1).fill(item('a', 4))),
    ).toThrow('invalid normalized input');
  });

  it('scores the seeded and clean evaluation corpus by document and affected element', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(corpus.version).toBe(1);
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    let totals = { truePositives: 0, extras: 0, misses: 0 };
    let totalUncertain = 0;

    for (const testCase of corpus.cases) {
      const result = detectAriaTreeSiblingSetSizeConflicts(
        corpus.provenance,
        corpus.mappings,
        testCase.rule,
        testCase.items,
        testCase.changedFiles,
      );
      const changed = indexChangedLines(testCase.changedFiles);
      for (const expected of testCase.expectedLabels) {
        expect(
          matchChange(changed, expected.path, expected.line),
          `${testCase.id}: change class at ${expected.path}:${expected.line}`,
        ).toBe(expected.change);
      }
      expect(result.uncertain, `${testCase.id}: uncertain count`).toBe(testCase.expectedUncertain);
      expect(result.unchanged, `${testCase.id}: unchanged count`).toBe(testCase.expectedUnchanged);
      expect(result.incompleteGroups, `${testCase.id}: incompleteGroups`).toBe(
        testCase.expectedIncompleteGroups,
      );
      totalUncertain += result.uncertain;

      const measured = score(result.diagnostics, testCase.expectedLabels);
      expect(measured.extras, `${testCase.id}: extras`).toBe(0);
      expect(measured.misses, `${testCase.id}: misses`).toBe(0);
      totals = {
        truePositives: totals.truePositives + measured.truePositives,
        extras: totals.extras + measured.extras,
        misses: totals.misses + measured.misses,
      };
    }

    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    console.info('AccessFirst static ARIA tree sibling set-size scores', {
      ...totals,
      precision,
      recall,
      uncertain: totalUncertain,
    });
    expect(totals).toEqual({ truePositives: 3, extras: 0, misses: 0 });
    expect(totalUncertain).toBe(5);
  });
});
