import { describe, expect, it } from 'vitest';
import {
  ARIA_LABEL_REFERENCE_CYCLES_VERSION,
  ARIA_LABEL_REFERENCE_CYCLE_RULE,
  ARIA_LABEL_REFERENCE_MAX_DOCUMENTS,
  ARIA_LABEL_REFERENCE_MAX_NODES,
  ARIA_LABEL_REFERENCE_MAX_TOKENS,
  ARIA_LABEL_REFERENCE_MAX_WITNESS_NODES,
  inspectAriaLabelReferenceCycles,
  type AriaLabelReferenceCycleInput,
} from '../src/aria-label-reference-cycles.js';
import type { AriaRelationshipNode } from '../src/aria-relationship-targets.js';

const node = (path: string, line: number, extra: Omit<AriaRelationshipNode, 'location'>) => ({
  location: { path, line },
  ...extra,
});
const doc = (
  id: string,
  nodes: readonly AriaRelationshipNode[],
  extra: Record<string, unknown> = {},
) => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});

describe('ARIA labelledby reference cycle inspection', () => {
  it('detects a two-node cycle once with a closed real witness and no WCAG or name claims', () => {
    const report = inspectAriaLabelReferenceCycles({
      documents: [
        doc('form', [
          node('src/form.tsx', 10, { treeScope: 'main', id: 'a', ariaLabelledby: 'b' }),
          node('src/form.tsx', 12, { treeScope: 'main', id: 'b', ariaLabelledby: 'a' }),
        ]),
      ],
    });

    expect(report.validatorVersion).toBe(ARIA_LABEL_REFERENCE_CYCLES_VERSION);
    expect(report.cycles).toHaveLength(1);
    expect(report.cycles[0]).toEqual({
      document: 'form',
      treeScope: 'main',
      memberCount: 2,
      locations: [
        { path: 'src/form.tsx', line: 10 },
        { path: 'src/form.tsx', line: 12 },
      ],
      witness: [
        { id: 'a', location: { path: 'src/form.tsx', line: 10 } },
        { id: 'b', location: { path: 'src/form.tsx', line: 12 } },
        { id: 'a', location: { path: 'src/form.tsx', line: 10 } },
      ],
      witnessTruncated: false,
    });
    expect(report.observations).toEqual([
      { rule: ARIA_LABEL_REFERENCE_CYCLE_RULE, location: { path: 'src/form.tsx', line: 10 } },
    ]);
    expect(JSON.stringify(report)).not.toMatch(/wcag|accessibleName/i);
  });

  it('detects longer cycles and reports overlapping cycles in one component once', () => {
    const report = inspectAriaLabelReferenceCycles({
      documents: [
        doc('long-and-overlapping', [
          node('src/a.tsx', 1, { treeScope: 'root', id: 'n1', ariaLabelledby: 'n2' }),
          node('src/a.tsx', 2, { treeScope: 'root', id: 'n2', ariaLabelledby: 'n3' }),
          node('src/a.tsx', 3, { treeScope: 'root', id: 'n3', ariaLabelledby: 'n4' }),
          node('src/a.tsx', 4, { treeScope: 'root', id: 'n4', ariaLabelledby: 'n1' }),
          node('src/b.tsx', 1, { treeScope: 'root', id: 'x', ariaLabelledby: 'y' }),
          node('src/b.tsx', 2, { treeScope: 'root', id: 'y', ariaLabelledby: 'x z' }),
          node('src/b.tsx', 3, { treeScope: 'root', id: 'z', ariaLabelledby: 'y' }),
        ]),
      ],
    });

    expect(report.cycles).toHaveLength(2);
    expect(report.cycles[0]).toMatchObject({
      memberCount: 4,
      witnessTruncated: false,
    });
    expect(report.cycles[0]?.witness.map((item) => item.id)).toEqual([
      'n1',
      'n2',
      'n3',
      'n4',
      'n1',
    ]);
    expect(report.cycles[1]).toMatchObject({
      memberCount: 3,
      witnessTruncated: false,
    });
    expect(report.cycles[1]?.witness.map((item) => item.id)).toEqual(['x', 'y', 'x']);
    expect(report.observations).toHaveLength(2);
  });

  it('excludes valid self-references from multi-element cycle findings', () => {
    const report = inspectAriaLabelReferenceCycles({
      documents: [
        doc('self', [
          node('src/self.tsx', 1, { treeScope: 'root', id: 'self', ariaLabelledby: 'self' }),
          node('src/self.tsx', 2, { treeScope: 'root', id: 'a', ariaLabelledby: 'a b' }),
          node('src/self.tsx', 3, { treeScope: 'root', id: 'b', ariaLabelledby: 'b a' }),
        ]),
      ],
    });

    expect(report.cycles).toHaveLength(1);
    expect(report.cycles[0]?.witness.map((item) => item.id)).toEqual(['a', 'b', 'a']);
  });

  it('deduplicates repeated references and ignores shared acyclic suffixes and incoming nodes', () => {
    const report = inspectAriaLabelReferenceCycles({
      documents: [
        doc('shape', [
          node('src/shape.tsx', 1, { treeScope: 'root', id: 'entry', ariaLabelledby: 'a' }),
          node('src/shape.tsx', 2, {
            treeScope: 'root',
            id: 'a',
            ariaLabelledby: 'b b suffix',
          }),
          node('src/shape.tsx', 3, {
            treeScope: 'root',
            id: 'b',
            ariaLabelledby: 'a\ta\nsuffix',
          }),
          node('src/shape.tsx', 4, { treeScope: 'root', id: 'suffix' }),
        ]),
      ],
    });

    expect(report.cycles).toHaveLength(1);
    expect(report.cycles[0]).toMatchObject({
      memberCount: 2,
      locations: [
        { path: 'src/shape.tsx', line: 2 },
        { path: 'src/shape.tsx', line: 3 },
      ],
      witnessTruncated: false,
    });
    expect(report.cycles[0]?.witness.map((item) => item.id)).toEqual(['a', 'b', 'a']);
  });

  it('does not treat missing IDs or duplicate targets as proven edges', () => {
    const report = inspectAriaLabelReferenceCycles({
      documents: [
        doc('unproven', [
          node('src/missing.tsx', 1, { treeScope: 'root', id: 'a', ariaLabelledby: 'missing b' }),
          node('src/missing.tsx', 2, { treeScope: 'root', id: 'b', ariaLabelledby: 'dup' }),
          node('src/missing.tsx', 3, { treeScope: 'root', id: 'dup', ariaLabelledby: 'a' }),
          node('src/missing.tsx', 4, { treeScope: 'root', id: 'dup', ariaLabelledby: 'a' }),
        ]),
      ],
    });

    expect(report.cycles).toEqual([]);
    expect(report.observations).toEqual([]);
  });

  it('isolates duplicate IDs across separate documents and tree scopes', () => {
    const report = inspectAriaLabelReferenceCycles({
      documents: [
        doc('doc-one', [
          node('src/one.tsx', 1, { treeScope: 'root', id: 'shared', ariaLabelledby: 'other' }),
          node('src/one.tsx', 2, { treeScope: 'root', id: 'other', ariaLabelledby: 'shared' }),
          node('src/one.tsx', 3, { treeScope: 'shadow', id: 'shared', ariaLabelledby: 'other' }),
        ]),
        doc('doc-two', [
          node('src/two.tsx', 1, { treeScope: 'root', id: 'shared', ariaLabelledby: 'other' }),
          node('src/two.tsx', 2, { treeScope: 'root', id: 'other', ariaLabelledby: 'shared' }),
        ]),
      ],
    });

    expect(report.cycles).toHaveLength(2);
    expect(report.cycles.map((cycle) => cycle.document)).toEqual(['doc-one', 'doc-two']);
    expect(report.cycles.every((cycle) => cycle.treeScope === 'root')).toBe(true);
  });

  it('returns identical results when documents, nodes, and tokens are reordered', () => {
    const first = inspectAriaLabelReferenceCycles({
      documents: [
        doc('doc-b', [
          node('src/b.tsx', 2, { treeScope: 's', id: 'b', ariaLabelledby: 'a extra' }),
          node('src/b.tsx', 1, { treeScope: 's', id: 'a', ariaLabelledby: 'b' }),
        ]),
        doc('doc-a', [
          node('src/a.tsx', 10, { treeScope: 's', id: 'x', ariaLabelledby: 'y' }),
          node('src/a.tsx', 20, { treeScope: 's', id: 'y', ariaLabelledby: 'x x' }),
        ]),
      ],
    });

    const second = inspectAriaLabelReferenceCycles({
      documents: [
        doc('doc-a', [
          node('src/a.tsx', 20, { treeScope: 's', id: 'y', ariaLabelledby: 'x' }),
          node('src/a.tsx', 10, { treeScope: 's', id: 'x', ariaLabelledby: 'y y' }),
        ]),
        doc('doc-b', [
          node('src/b.tsx', 1, { treeScope: 's', id: 'a', ariaLabelledby: 'b' }),
          node('src/b.tsx', 2, { treeScope: 's', id: 'b', ariaLabelledby: 'extra a' }),
        ]),
      ],
    });

    expect(second).toEqual(first);
  });

  it('bounds the cycle witness for cycles longer than the witness cap', () => {
    const size = ARIA_LABEL_REFERENCE_MAX_WITNESS_NODES + 4;
    const nodes = Array.from({ length: size }, (_, index) =>
      node('src/ring.tsx', index + 1, {
        treeScope: 'root',
        id: `n${String(index).padStart(2, '0')}`,
        ariaLabelledby: `n${String((index + 1) % size).padStart(2, '0')}`,
      }),
    );

    const report = inspectAriaLabelReferenceCycles({ documents: [doc('ring', nodes)] });

    expect(report.cycles).toHaveLength(1);
    expect(report.cycles[0]?.memberCount).toBe(size);
    expect(report.cycles[0]?.witness).toHaveLength(ARIA_LABEL_REFERENCE_MAX_WITNESS_NODES);
    expect(report.cycles[0]?.witnessTruncated).toBe(true);
  });

  it('rejects ambiguous document identity and invalid normalized inputs', () => {
    expect(() =>
      inspectAriaLabelReferenceCycles({ documents: [doc('dup', []), doc('dup', [])] }),
    ).toThrow('invalid normalized input');

    expect(() =>
      inspectAriaLabelReferenceCycles({
        documents: [
          doc('bad-path', [
            node('../escape.tsx', 1, { treeScope: 'root', id: 'a', ariaLabelledby: 'b' }),
          ]),
        ],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      inspectAriaLabelReferenceCycles({
        documents: [
          doc('bad-ctrl', [
            node('src/a.tsx', 1, { treeScope: 'root', id: 'a', ariaLabelledby: 'b\u0001c' }),
          ]),
        ],
      }),
    ).toThrow('invalid normalized input');

    const sparse = [] as AriaRelationshipNode[];
    sparse[1] = node('src/a.tsx', 1, { treeScope: 'root', id: 'a' });
    expect(() => inspectAriaLabelReferenceCycles({ documents: [doc('sparse', sparse)] })).toThrow(
      'invalid normalized input',
    );
  });

  it('enforces document, node, token, and character limits', () => {
    const tooManyDocs: AriaLabelReferenceCycleInput = {
      documents: Array.from({ length: ARIA_LABEL_REFERENCE_MAX_DOCUMENTS + 1 }, (_, index) =>
        doc(`d${index}`, []),
      ),
    };
    expect(() => inspectAriaLabelReferenceCycles(tooManyDocs)).toThrow('invalid normalized input');

    const tooManyNodes: AriaLabelReferenceCycleInput = {
      documents: [
        doc(
          'nodes',
          Array.from({ length: ARIA_LABEL_REFERENCE_MAX_NODES + 1 }, (_, index) =>
            node('src/a.tsx', index + 1, { treeScope: 'root' }),
          ),
        ),
      ],
    };
    expect(() => inspectAriaLabelReferenceCycles(tooManyNodes)).toThrow('invalid normalized input');

    const tokenList = Array.from({ length: 1_000 }, () => 'x').join(' ');
    const tooManyTokens: AriaLabelReferenceCycleInput = {
      documents: [
        doc(
          'tokens',
          Array.from({ length: Math.floor(ARIA_LABEL_REFERENCE_MAX_TOKENS / 1_000) + 1 }, (_, i) =>
            node('src/a.tsx', i + 1, { treeScope: 'root', ariaLabelledby: tokenList }),
          ),
        ),
      ],
    };
    expect(() => inspectAriaLabelReferenceCycles(tooManyTokens)).toThrow(
      'invalid normalized input',
    );

    const longRef = 'a'.repeat(50_000);
    const tooManyChars: AriaLabelReferenceCycleInput = {
      documents: [
        doc(
          'chars',
          Array.from({ length: 21 }, (_, i) =>
            node('src/a.tsx', i + 1, { treeScope: 'root', ariaLabelledby: longRef }),
          ),
        ),
      ],
    };
    expect(() => inspectAriaLabelReferenceCycles(tooManyChars)).toThrow('invalid normalized input');
  });
});
