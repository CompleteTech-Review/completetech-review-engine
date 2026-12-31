import { describe, expect, it } from 'vitest';
import { inspectAriaExpandedVisibility } from '../src/aria-expanded-visibility.js';

const node = (line: number, extra: Record<string, unknown> = {}) => ({
  location: { path: 'src/disclosure.tsx', line },
  treeScope: 'document',
  ...extra,
});
const document = (nodes: readonly unknown[], extra: Record<string, unknown> = {}) => ({
  id: 'page',
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});
const input = (docs: readonly unknown[]) => ({ documents: docs });

describe('ARIA expanded visibility inspection', () => {
  it('reports expanded triggers whose unique controlled region is explicitly hidden, with both locations', () => {
    const result = inspectAriaExpandedVisibility({
      ...input([
        document([
          node(2, { ariaExpanded: true, ariaControls: 'panel' }),
          node(8, { id: 'panel', hiddenState: 'hidden' }),
        ]),
      ]),
      ruleMappings: [{ rule: 'aria/expanded-hidden-region', wcag: ['4.1.2'] }],
    } as never);
    expect(result.observations).toEqual([
      {
        rule: 'aria/expanded-hidden-region',
        triggerLocation: { path: 'src/disclosure.tsx', line: 2 },
        regionLocation: { path: 'src/disclosure.tsx', line: 8 },
        wcag: ['4.1.2'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('requires complete stable input, known hidden state, and excludes hidden-until-found', () => {
    const nodes = [
      node(2, { ariaExpanded: true, ariaControls: 'panel' }),
      node(8, { id: 'panel', hiddenState: 'hidden' }),
    ];
    const result = inspectAriaExpandedVisibility(
      input([
        document(nodes, { complete: false }),
        document(nodes, { id: 'dynamic', dynamicContent: true }),
        document([nodes[0], node(8, { id: 'panel', hiddenState: 'unknown' })], { id: 'unknown' }),
        document([nodes[0], node(8, { id: 'panel', hiddenState: 'hidden-until-found' })], {
          id: 'until-found',
        }),
      ]) as never,
    );
    expect(result.observations).toEqual([]);
  });

  it('ignores collapsed triggers and only resolves one unique target in the same scope', () => {
    const result = inspectAriaExpandedVisibility(
      input([
        document([
          node(1, { ariaExpanded: false, ariaControls: 'panel' }),
          node(2, { ariaExpanded: true, ariaControls: 'duplicate' }),
          node(3, { id: 'duplicate', hiddenState: 'hidden' }),
          node(4, { id: 'duplicate', hiddenState: 'hidden' }),
          node(5, { ariaExpanded: true, ariaControls: 'other-scope', treeScope: 'shadow' }),
          node(6, { id: 'other-scope', hiddenState: 'hidden', treeScope: 'document' }),
          node(7, { ariaExpanded: true, ariaControls: 'one two' }),
          node(8, { id: 'one', hiddenState: 'hidden' }),
          node(9, { id: 'two', hiddenState: 'hidden' }),
        ]),
      ]) as never,
    );
    expect(result.observations).toEqual([]);
  });

  it('sorts output independently of input ordering and attaches only supplied mappings', () => {
    const nodes = [
      node(9, { id: 'b', hiddenState: 'hidden' }),
      node(4, { ariaExpanded: true, ariaControls: 'b' }),
      node(7, { id: 'a', hiddenState: 'hidden' }),
      node(1, { ariaExpanded: true, ariaControls: 'a' }),
    ];
    const run = (ordered: readonly unknown[]) =>
      inspectAriaExpandedVisibility({
        documents: [document(ordered)],
        ruleMappings: [{ rule: 'aria/expanded-hidden-region', wcag: ['4.1.2'] }],
      } as never);
    expect(run(nodes)).toEqual(run([...nodes].reverse()));
    expect(run(nodes).observations.map((item) => item.wcag)).toEqual([['4.1.2'], ['4.1.2']]);
    expect(
      inspectAriaExpandedVisibility(input([document(nodes)]) as never).observations[0]?.wcag,
    ).toEqual([]);
  });

  it('rejects malformed or overlarge normalized inventories', () => {
    expect(() =>
      inspectAriaExpandedVisibility(
        input([document([node(1, { ariaExpanded: 'true', ariaControls: 'panel' })])]) as never,
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      inspectAriaExpandedVisibility(
        input(Array.from({ length: 201 }, (_, i) => document([], { id: `d${i}` }))) as never,
      ),
    ).toThrow('invalid normalized input');
  });
});
