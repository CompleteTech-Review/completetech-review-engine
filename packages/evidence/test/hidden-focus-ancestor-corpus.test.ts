import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  evaluateAriaHiddenFocusCoverage,
  type AriaHiddenFocusDiagnostic as Diagnostic,
  type AriaHiddenFocusInput,
  type AriaHiddenFocusNode as Node,
} from '../src/aria-hidden-focus-coverage.js';

type Label =
  | Diagnostic
  | {
      status: 'clean';
      treeScope: string;
      nodeId: string;
      location: Node['location'];
    };

interface Move {
  id: string;
  path: string;
  from: string;
  to: string;
  wrapper: Node['ariaHidden'];
  focusability: Node['focusability'];
  secondButton?: boolean;
  visibleTwin?: boolean;
  toolVersion?: string;
  base: Label[];
  head: Label[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/hidden-focus-ancestor-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Pick<AriaHiddenFocusInput, 'provenance' | 'mappings'> & {
  version: number;
  cases: Move[];
};

// Only the parent of actions changes between snapshots. The preview reuses the
// component's IDs and source range but keeps its own visible toolbar.
function tree(move: Move, treeScope: string, parent: string): Node[] {
  const { path } = move;
  function container(
    id: string,
    parentId: string | null,
    line: number,
    ariaHidden: Node['ariaHidden'] = 'unset',
  ): Node {
    return {
      treeScope,
      id,
      parentId,
      ariaHidden,
      focusability: 'nonfocusable',
      location: { path, line },
    };
  }
  function button(id: string, column: number, endColumn: number): Node {
    return {
      treeScope,
      id,
      parentId: 'actions',
      ariaHidden: 'unset',
      focusability: move.focusability,
      location: { path, line: 20, column, endLine: 20, endColumn },
    };
  }
  return [
    container('root', null, 1),
    container('toolbar', 'root', 3),
    container('drawer', 'root', 6, 'true'),
    container('panel', 'drawer', 9, 'true'),
    container('conditional', 'drawer', 12, 'dynamic'),
    container('actions', parent, 18, move.wrapper),
    ...(move.secondButton && treeScope === 'page' ? [button('reset', 21, 35)] : []),
    button('save', 5, 18),
  ];
}

// Reconstruct a label from the scoped parent chain without calling either
// production helper. Broken fixture links must fail, never imply visibility.
function classify(node: Node, input: AriaHiddenFocusInput): Label {
  const scope = input.nodes.filter((other) => other.treeScope === node.treeScope);
  const ancestors: Node[] = [];
  let current = node;
  while (current.parentId !== null) {
    const parent = scope.find((other) => other.id === current.parentId);
    if (!parent || ancestors.includes(parent)) throw new Error('Invalid fixture ancestry');
    ancestors.push(parent);
    current = parent;
  }

  const source = { treeScope: node.treeScope, nodeId: node.id, location: node.location };
  const evidence = {
    evidenceLevel: 'static_tool',
    evidence: { source: 'static_tool', tier: 0 },
  } as const;
  if (node.focusability === 'uncertain' || ancestors.some((a) => a.ariaHidden === 'dynamic')) {
    return {
      ...source,
      ...evidence,
      status: 'inconclusive',
      reason: node.focusability === 'uncertain' ? 'uncertain_focusability' : 'dynamic_ancestry',
    };
  }
  const hidden = ancestors.filter((a) => a.ariaHidden === 'true').map((a) => a.id);
  if (!hidden.length) return { ...source, status: 'clean' };

  const rule = 'aria-hidden-focus';
  const match = input.mappings.rules.find(
    (entry) =>
      entry.tool === input.provenance.tool &&
      entry.toolVersion === input.provenance.toolVersion &&
      entry.rule === rule,
  );
  return {
    ...source,
    ...evidence,
    status: 'violation',
    hidingAncestorId: hidden[0]!,
    hidingAncestorIds: hidden,
    rule,
    mapping: match ? 'mapped' : 'unmapped',
    ...(match ? { findingType: match.findingType } : {}),
    wcag: match?.wcag ?? [],
  };
}

function replay(move: Move, snapshot: 'base' | 'head') {
  const nodes = tree(move, 'page', snapshot === 'base' ? move.from : move.to);
  if (move.visibleTwin) nodes.push(...tree(move, 'preview', 'toolbar'));
  const input = {
    nodes,
    provenance: {
      ...corpus.provenance,
      toolVersion: move.toolVersion ?? corpus.provenance.toolVersion,
    },
    mappings: corpus.mappings,
  };
  const controls = nodes.filter((node) => node.focusability !== 'nonfocusable');
  const labels = move[snapshot];
  const context = move.id + ' ' + snapshot;
  expect(
    controls.map((node) => classify(node, input)),
    context,
  ).toStrictEqual(labels);

  const diagnostics = labels.filter((label) => label.status !== 'clean');
  const result = evaluateAriaHiddenFocusCoverage(input);
  expect(result, context).toStrictEqual({
    validatorVersion: '1.0.0',
    mappingVersion: 'accessfirst-map-1',
    rule: 'aria-hidden-focus',
    evidenceCeiling: 'static_tool',
    skippedNonfocusable: nodes.length - controls.length,
    violationCount: diagnostics.filter((d) => d.status === 'violation').length,
    inconclusiveCount: diagnostics.filter((d) => d.status === 'inconclusive').length,
    diagnostics,
  });
  expect(
    evaluateAriaHiddenFocusCoverage({ ...input, nodes: nodes.toReversed() }),
    context,
  ).toStrictEqual(result);
  return result;
}

function score(actual: readonly Diagnostic[], labels: readonly Label[]) {
  const remaining = labels.filter((label) => label.status === 'violation');
  const violations = actual.filter((d) => d.status === 'violation');
  const expected = remaining.length;
  for (const diagnostic of violations) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = expected - remaining.length;
  return { truePositives, extras: violations.length - truePositives, misses: remaining.length };
}

describe('AccessFirst hidden focus ancestor corpus v1', () => {
  it('checks both snapshots independently and scores only definite head violations per case', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, from, to, wrapper }) => [id, from, to, wrapper])).toStrictEqual([
      ['explicit-false', 'toolbar', 'drawer', 'false'],
      ['nested-scopes', 'toolbar', 'panel', 'false'],
      ['restore-visible', 'panel', 'toolbar', 'unset'],
      ['visible-sibling', 'toolbar', 'root', 'unset'],
      ['unmapped-version', 'root', 'drawer', 'unset'],
      ['uncertain-focus', 'toolbar', 'drawer', 'unset'],
      ['dynamic-ancestor', 'root', 'conditional', 'unset'],
    ]);

    const totals = { truePositives: 0, extras: 0, misses: 0, clean: 0, inconclusive: 0 };
    for (const move of corpus.cases) {
      replay(move, 'base');
      const head = replay(move, 'head');
      const measured = score(head.diagnostics, move.head);
      totals.truePositives += measured.truePositives;
      totals.extras += measured.extras;
      totals.misses += measured.misses;
      totals.clean += move.head.filter((label) => label.status === 'clean').length;
      totals.inconclusive += head.inconclusiveCount;
    }
    const { truePositives, extras, misses } = totals;
    const result = {
      ...totals,
      precision: truePositives / (truePositives + extras),
      recall: truePositives / (truePositives + misses),
    };
    console.info('Local hidden focus ancestor scores', result);
    expect(result).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      clean: 3,
      inconclusive: 2,
      precision: 1,
      recall: 1,
    });
  });

  it('scores one miss and one extra when a label overlooks the inner panel', () => {
    const move = corpus.cases.find((item) => item.id === 'nested-scopes')!;
    const head = replay(move, 'head');
    const wrong = move.head.map((label) =>
      label.status === 'violation' && label.nodeId === 'save'
        ? { ...label, hidingAncestorId: 'drawer', hidingAncestorIds: ['drawer'] }
        : label,
    );
    expect(score(head.diagnostics, wrong)).toEqual({ truePositives: 1, extras: 1, misses: 1 });
  });

  it('distinguishes the same button at the same source range in another scope', () => {
    const move = corpus.cases.find((item) => item.id === 'nested-scopes')!;
    const head = replay(move, 'head');
    const swapped = move.head.map((label) =>
      label.nodeId === 'save'
        ? { ...label, treeScope: label.treeScope === 'page' ? 'preview' : 'page' }
        : label,
    );
    expect(score(head.diagnostics, swapped)).toEqual({ truePositives: 1, extras: 1, misses: 1 });
  });
});
