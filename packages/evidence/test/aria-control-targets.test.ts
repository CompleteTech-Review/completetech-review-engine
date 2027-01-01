import { describe, expect, it } from 'vitest';
import { inspectAriaControlTargets, type AriaControlNode } from '../src/aria-control-targets.js';

const node = (path: string, line: number, extra: Omit<AriaControlNode, 'location'>) => ({
  location: { path, line },
  ...extra,
});
const document = (
  id: string,
  nodes: readonly AriaControlNode[],
  extra: Record<string, unknown> = {},
) => ({ id, complete: true, dynamicContent: false, nodes, ...extra });
const provenance = { status: 'executed', tool: 'accessfirst', toolVersion: '1.0.0' } as const;
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: 'accessfirst',
      toolVersion: '1.0.0',
      rule: 'aria/controls-target',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};

describe('ARIA controls target inspection', () => {
  it('resolves targets across reordered nodes within document and tree scope', () => {
    const result = inspectAriaControlTargets(
      {
        documents: [
          document('one', [
            node('src/ui.tsx', 10, { treeScope: 'main', ariaControls: 'panel details' }),
            node('src/ui.tsx', 2, { treeScope: 'main', id: 'panel' }),
            node('src/ui.tsx', 3, { treeScope: 'main', id: 'details' }),
          ]),
        ],
      },
      provenance,
      mappings,
    );
    expect(result.results.map(({ token, status }) => [token, status])).toEqual([
      ['panel', 'resolved'],
      ['details', 'resolved'],
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('isolates shared IDs across scopes and documents and reports ambiguous duplicates', () => {
    const result = inspectAriaControlTargets(
      {
        documents: [
          document('one', [
            node('src/a.tsx', 1, { treeScope: 'shadow', ariaControls: 'shared ambiguous absent' }),
            node('src/a.tsx', 2, { treeScope: 'document', id: 'shared' }),
            node('src/a.tsx', 2, { treeScope: 'shadow', id: 'shared' }),
            node('src/a.tsx', 3, { treeScope: 'shadow', id: 'ambiguous' }),
            node('src/a.tsx', 4, { treeScope: 'shadow', id: 'ambiguous' }),
          ]),
          document('two', [node('src/b.tsx', 5, { treeScope: 'shadow', id: 'shared' })]),
        ],
      },
      provenance,
      mappings,
    );
    expect(result.results.map(({ token, status }) => [token, status])).toEqual([
      ['shared', 'resolved'],
      ['ambiguous', 'duplicate'],
      ['absent', 'missing'],
    ]);
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics.every(({ mapping }) => mapping === 'mapped')).toBe(true);
  });

  it('ignores empty attributes and does not claim missing targets in partial or dynamic trees', () => {
    const result = inspectAriaControlTargets(
      {
        documents: [
          document('empty', [node('src/a.tsx', 1, { treeScope: 'root', ariaControls: ' \t\n ' })]),
          document(
            'partial',
            [node('src/a.tsx', 2, { treeScope: 'root', ariaControls: 'later' })],
            { complete: false },
          ),
          document(
            'dynamic',
            [node('src/a.tsx', 3, { treeScope: 'root', ariaControls: 'later' })],
            { dynamicContent: true },
          ),
        ],
      },
      provenance,
      mappings,
    );
    expect(result.results.map(({ status }) => status)).toEqual(['unknown', 'unknown']);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps unsupported caller mappings explicitly unmapped and preserves provenance binding', () => {
    const result = inspectAriaControlTargets(
      {
        documents: [
          document('one', [node('src/a.tsx', 1, { treeScope: 'root', ariaControls: 'missing' })]),
        ],
      },
      provenance,
      { version: '2026.2', rules: [] },
    );
    expect(result.diagnostics).toMatchObject([
      { rule: 'aria/controls-target', mapping: 'unmapped', wcag: [], evidenceLevel: 'static_tool' },
    ]);
    expect(result.mappingVersion).toBe('2026.2');
  });

  it('bounds token processing', () => {
    const ariaControls = Array.from({ length: 20_001 }, (_, index) => `target${index}`).join(' ');
    expect(() =>
      inspectAriaControlTargets(
        {
          documents: [
            document('large', [node('src/a.tsx', 1, { treeScope: 'root', ariaControls })]),
          ],
        },
        provenance,
        mappings,
      ),
    ).toThrow('invalid normalized input');
  });
});
