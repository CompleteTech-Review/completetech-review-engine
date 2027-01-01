import { describe, expect, it } from 'vitest';
import { analyzeAriaOwnershipGraph } from '../src/aria-ownership-graph.js';

const location = (line: number) => ({ path: 'src/page.tsx', line, column: 3 });
const node = (documentId: string, identity: string, id: string, line = 1) => ({
  documentId,
  identity,
  id,
  location: location(line),
});
const owns = (documentId: string, ownerIdentity: string, targetId: string, line: number) => ({
  documentId,
  ownerIdentity,
  relationship: 'aria-owns' as const,
  targetId,
  location: location(line),
});
const analyze = (input: unknown) => analyzeAriaOwnershipGraph(input as never);

describe('AccessFirst ARIA ownership graph', () => {
  it('finds self ownership, multi-node cycles, and conflicting owners with source locations', () => {
    const result = analyzeAriaOwnershipGraph({
      documents: [{ documentId: 'doc', inventory: 'complete' }],
      nodes: [
        node('doc', 'a', 'a-id'),
        node('doc', 'b', 'b-id'),
        node('doc', 'c', 'c-id'),
        node('doc', 'd', 'd-id'),
      ],
      relationships: [
        owns('doc', 'a', 'a-id', 10),
        owns('doc', 'a', 'b-id', 11),
        owns('doc', 'b', 'c-id', 12),
        owns('doc', 'c', 'b-id', 13),
        owns('doc', 'd', 'b-id', 14),
      ],
    });
    expect(result.diagnostics.map(({ code }) => code)).toEqual([
      'self-ownership',
      'ownership-cycle',
      'conflicting-owners',
    ]);
    expect(result.diagnostics[0]?.locations).toEqual([location(10)]);
    expect(result.diagnostics[1]?.identities).toEqual(['b', 'c']);
    expect(result.diagnostics[2]?.identities).toEqual(['a', 'b', 'c', 'd']);
    expect(result.diagnostics.every((entry) => entry.evidenceLevel === 'static_tool')).toBe(true);
  });

  it('deduplicates repeated owner tokens and keeps labelled-by out of ownership analysis', () => {
    const input: Parameters<typeof analyzeAriaOwnershipGraph>[0] = {
      documents: [{ documentId: 'doc', inventory: 'complete' }],
      nodes: [node('doc', 'owner', 'owner-id'), node('doc', 'child', 'child-id')],
      relationships: [
        owns('doc', 'owner', 'child-id', 2),
        owns('doc', 'owner', 'child-id', 3),
        { ...owns('doc', 'owner', 'child-id', 4), relationship: 'aria-labelledby' },
      ],
    };
    expect(analyzeAriaOwnershipGraph(input).diagnostics).toEqual([]);
  });

  it('resolves identical IDs independently in different documents', () => {
    const result = analyzeAriaOwnershipGraph({
      documents: [
        { documentId: 'one', inventory: 'complete' },
        { documentId: 'two', inventory: 'complete' },
      ],
      nodes: [
        node('one', 'owner-one', 'same'),
        node('one', 'child-one', 'child'),
        node('two', 'owner-two', 'same'),
        node('two', 'child-two', 'child'),
      ],
      relationships: [owns('one', 'owner-one', 'child', 5), owns('two', 'owner-two', 'child', 6)],
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('keeps unresolved, ambiguous, and partial inventory targets separate from proven conflicts', () => {
    const result = analyzeAriaOwnershipGraph({
      documents: [{ documentId: 'partial', inventory: 'partial' }],
      nodes: [
        node('partial', 'owner-a', 'a'),
        node('partial', 'owner-b', 'b'),
        node('partial', 'dup-1', 'duplicate'),
        node('partial', 'dup-2', 'duplicate'),
        node('partial', 'child', 'child'),
      ],
      relationships: [
        owns('partial', 'owner-a', 'child', 2),
        owns('partial', 'owner-b', 'child', 3),
        owns('partial', 'owner-a', 'missing', 4),
        owns('partial', 'owner-a', 'duplicate', 5),
      ],
    });
    expect(result.diagnostics.map((entry) => entry.code)).toEqual(['conflicting-owners']);
    expect(result.unresolved.map(({ reason }) => reason)).toEqual(['ambiguous', 'not-found']);
    expect(result.unresolved.map(({ location: loc }) => loc)).toEqual([location(5), location(4)]);
  });

  it('returns deterministic ordering regardless of record order', () => {
    const documents = [{ documentId: 'doc', inventory: 'complete' as const }];
    const nodes = [
      node('doc', 'z-owner', 'z'),
      node('doc', 'b-child', 'b'),
      node('doc', 'a-owner', 'a'),
      node('doc', 'c-child', 'c'),
    ];
    const relationships = [
      owns('doc', 'z-owner', 'b', 8),
      owns('doc', 'a-owner', 'b', 7),
      owns('doc', 'z-owner', 'c', 9),
      owns('doc', 'a-owner', 'c', 6),
    ];
    const first = analyzeAriaOwnershipGraph({ documents, nodes, relationships });
    const second = analyzeAriaOwnershipGraph({
      documents,
      nodes: [...nodes].reverse(),
      relationships: [...relationships].reverse(),
    });
    expect(first).toEqual(second);
  });

  it('rejects invalid and oversized normalized inventories', () => {
    const valid = {
      documents: [{ documentId: 'doc', inventory: 'complete' as const }],
      nodes: [node('doc', 'owner', 'owner-id')],
      relationships: [],
    };
    expect(() =>
      analyze({
        ...valid,
        nodes: [node('doc', 'owner', 'owner-id'), node('doc', 'owner', 'other')],
      }),
    ).toThrow('invalid normalized input');
    expect(() => analyze({ ...valid, relationships: [owns('unknown', 'owner', 'x', 1)] })).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      analyze({ ...valid, nodes: Array(1001).fill(node('doc', 'owner', 'owner-id')) }),
    ).toThrow('invalid normalized input');
  });
});
