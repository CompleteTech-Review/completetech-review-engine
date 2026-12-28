import { describe, expect, it } from 'vitest';
import {
  planEdgeOrdering,
  type EdgeInventory,
  type PlannedEdge,
} from '../src/plan-edge-ordering.js';

const identities = [
  { key: 'issue:a', id: 'A' },
  { key: 'issue:b', id: 'B' },
  { key: 'issue:c', id: 'C' },
  { key: 'issue:d', id: 'D' },
];
const approved: PlannedEdge[] = [
  { kind: 'sub_issue', from: 'issue:a', to: 'issue:b' },
  { kind: 'blocked_by', from: 'issue:c', to: 'issue:b' },
  { kind: 'blocked_by', from: 'issue:d', to: 'issue:b' },
];
const inventory: EdgeInventory = {
  repository: 'repo',
  complete: true,
  edges: [
    { kind: 'sub_issue', from: 'A', to: 'B' },
    { kind: 'blocked_by', from: 'X', to: 'Y' },
  ],
};

describe('offline edge ordering', () => {
  it('resolves significant key whitespace exactly and suppresses the link on retry', () => {
    const mapping = [
      { key: 'issue:task', id: 'A' },
      { key: 'issue:task ', id: 'B' },
      { key: 'issue:other', id: 'C' },
    ];
    const edges: PlannedEdge[] = [
      { kind: 'sub_issue', from: 'issue:task ', to: 'issue:other' },
      { kind: 'blocked_by', from: 'issue:other', to: 'issue:task ' },
    ];
    const empty: EdgeInventory = { repository: 'repo', complete: true, edges: [] };
    const expected: EdgeInventory['edges'] = [
      { kind: 'blocked_by', from: 'C', to: 'B' },
      { kind: 'sub_issue', from: 'B', to: 'C' },
    ];
    expect(planEdgeOrdering('repo', mapping, edges, empty)).toEqual(expected);
    expect(planEdgeOrdering('repo', mapping, edges, { ...empty, edges: expected })).toEqual([]);
  });

  it('suppresses observed links, preserves unrelated edges and sorts a partially applied batch', () => {
    const original = structuredClone({ identities, approved, inventory });
    const expected = [
      { kind: 'blocked_by', from: 'C', to: 'B' },
      { kind: 'blocked_by', from: 'D', to: 'B' },
    ];
    expect(planEdgeOrdering('repo', identities, approved, inventory)).toEqual(expected);
    expect(
      planEdgeOrdering('repo', [...identities].reverse(), [...approved].reverse(), {
        ...inventory,
        edges: [...inventory.edges].reverse(),
      }),
    ).toEqual(expected);
    expect({ identities, approved, inventory }).toEqual(original);
  });

  it('returns an empty batch on retry when all links are observed', () => {
    expect(
      planEdgeOrdering('repo', identities, approved, {
        ...inventory,
        edges: [
          ...inventory.edges,
          { kind: 'blocked_by', from: 'C', to: 'B' },
          { kind: 'blocked_by', from: 'D', to: 'B' },
        ],
      }),
    ).toEqual([]);
  });

  it('treats reversed links as distinct and rejects a resulting cycle', () => {
    expect(() =>
      planEdgeOrdering(
        'repo',
        identities,
        [{ kind: 'blocked_by', from: 'issue:b', to: 'issue:c' }],
        { ...inventory, edges: [{ kind: 'blocked_by', from: 'C', to: 'B' }] },
      ),
    ).toThrow(/cycle/i);
    expect(
      planEdgeOrdering(
        'repo',
        identities,
        [{ kind: 'blocked_by', from: 'issue:b', to: 'issue:c' }],
        inventory,
      ),
    ).toEqual([{ kind: 'blocked_by', from: 'B', to: 'C' }]);
  });

  it('rejects missing endpoints, self-links, duplicate inputs and ambiguous identities', () => {
    const run = (edges: PlannedEdge[]) => planEdgeOrdering('repo', identities, edges, inventory);
    expect(() => run([{ kind: 'blocked_by', from: 'issue:a', to: 'issue:missing' }])).toThrow();
    expect(() => run([{ kind: 'blocked_by', from: 'issue:a', to: 'issue:a' }])).toThrow();
    expect(() => run([approved[1]!, approved[1]!])).toThrow();
    expect(() =>
      planEdgeOrdering('repo', [...identities, identities[0]!], approved, inventory),
    ).toThrow();
    expect(() =>
      planEdgeOrdering(
        'repo',
        [...identities, { key: 'issue:other', id: 'A' }],
        approved,
        inventory,
      ),
    ).toThrow();
    expect(() =>
      planEdgeOrdering('repo', identities, approved, {
        ...inventory,
        edges: [...inventory.edges, inventory.edges[0]!],
      }),
    ).toThrow();
  });

  it('rejects conflicting parents and cycles across existing and proposed links', () => {
    expect(() =>
      planEdgeOrdering(
        'repo',
        identities,
        [{ kind: 'sub_issue', from: 'issue:c', to: 'issue:b' }],
        inventory,
      ),
    ).toThrow(/parent/i);
    expect(() =>
      planEdgeOrdering(
        'repo',
        identities,
        [
          { kind: 'sub_issue', from: 'issue:b', to: 'issue:c' },
          { kind: 'sub_issue', from: 'issue:c', to: 'issue:a' },
        ],
        inventory,
      ),
    ).toThrow(/cycle/i);
    expect(() =>
      planEdgeOrdering(
        'repo',
        identities,
        [{ kind: 'blocked_by', from: 'issue:b', to: 'issue:c' }],
        {
          ...inventory,
          edges: [
            { kind: 'blocked_by', from: 'C', to: 'X' },
            { kind: 'blocked_by', from: 'X', to: 'B' },
          ],
        },
      ),
    ).toThrow(/cycle/i);
  });

  it('validates binding and malformed or inconsistent inventory before returning', () => {
    expect(() => planEdgeOrdering('other', identities, [], inventory)).toThrow();
    expect(() =>
      planEdgeOrdering('repo', identities, [], { ...inventory, complete: false } as never),
    ).toThrow();
    expect(() =>
      planEdgeOrdering('repo', identities, [], {
        ...inventory,
        edges: [{ kind: 'sub_issue', from: 'A', to: 'A' }],
      }),
    ).toThrow();
    expect(() =>
      planEdgeOrdering('repo', identities, [], {
        ...inventory,
        edges: [
          { kind: 'sub_issue', from: 'A', to: 'B' },
          { kind: 'sub_issue', from: 'X', to: 'B' },
        ],
      }),
    ).toThrow(/parent/i);
    expect(() =>
      planEdgeOrdering(
        'repo',
        identities,
        [{ kind: 'bad', from: 'issue:a', to: 'issue:b' }] as never,
        inventory,
      ),
    ).toThrow();
    expect(() => planEdgeOrdering('repo', [{ key: 'issue:', id: 'A' }], [], inventory)).toThrow();
    expect(() => planEdgeOrdering('repo', identities, new Array(1), inventory)).toThrow();
    expect(() =>
      planEdgeOrdering(
        'repo',
        identities,
        [{ kind: 'sub_issue', from: 'issue: ', to: 'issue:b' }],
        inventory,
      ),
    ).toThrow('Invalid edge');
    expect(() =>
      planEdgeOrdering('repo', identities, [], {
        ...inventory,
        edges: [{ kind: 'sub_issue', from: 'A ', to: 'B' }],
      }),
    ).toThrow('Invalid edge');
  });
});
