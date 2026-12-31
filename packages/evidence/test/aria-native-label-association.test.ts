import { describe, expect, it } from 'vitest';
import {
  inspectAriaNativeLabelAssociation,
  type AriaNativeLabelNode,
} from '../src/aria-native-label-association.js';

const node = (path: string, line: number, extra: Omit<AriaNativeLabelNode, 'location'>) => ({
  location: { path, line },
  ...extra,
});
const document = (
  id: string,
  nodes: readonly AriaNativeLabelNode[],
  extra: Record<string, unknown> = {},
) => ({ id, complete: true, dynamicContent: false, nodes, ...extra });
const input = (
  documents: ReturnType<typeof document>[],
  mappings = [
    {
      tool: 'static-html',
      toolVersion: '1.0.0',
      rule: 'html/label-for-target',
      findingType: 'semantics' as const,
      wcag: ['1.3.1'],
    },
  ],
) => ({
  provenance: { status: 'executed' as const, tool: 'static-html', toolVersion: '1.0.0' },
  mappings: { version: 'mapping-2026-01', rules: mappings },
  documents,
});

describe('explicit native label association evidence', () => {
  it('resolves multiple labels to one visible or hidden labelable input and preserves mappings and locations', () => {
    const result = inspectAriaNativeLabelAssociation(
      input([
        document('form', [
          node('src/form.tsx', 10, { treeScope: 'doc', labelable: 'unknown', labelFor: 'email' }),
          node('src/form.tsx', 11, { treeScope: 'doc', labelable: 'unknown', labelFor: 'email' }),
          node('src/form.tsx', 12, { treeScope: 'doc', id: 'email', labelable: 'yes' }),
          node('src/form.tsx', 13, { treeScope: 'doc', id: 'secret', labelable: 'yes' }),
          node('src/form.tsx', 14, { treeScope: 'doc', labelable: 'unknown', labelFor: 'secret' }),
        ]),
      ]),
    );
    expect(result.results.map(({ status }) => status)).toEqual([
      'resolved',
      'resolved',
      'resolved',
    ]);
    expect(result.mappingVersion).toBe('mapping-2026-01');
    expect(result.observations).toEqual([]);
  });

  it('distinguishes missing, duplicate, and known non-labelable targets in their scope', () => {
    const result = inspectAriaNativeLabelAssociation(
      input([
        document('d', [
          node('src/a.tsx', 1, { treeScope: 'root', labelable: 'unknown', labelFor: 'absent' }),
          node('src/a.tsx', 2, { treeScope: 'root', labelable: 'unknown', labelFor: 'twice' }),
          node('src/a.tsx', 3, { treeScope: 'root', id: 'twice', labelable: 'yes' }),
          node('src/a.tsx', 4, { treeScope: 'root', id: 'twice', labelable: 'no' }),
          node('src/a.tsx', 5, { treeScope: 'root', labelable: 'unknown', labelFor: 'div' }),
          node('src/a.tsx', 6, { treeScope: 'root', id: 'div', labelable: 'no' }),
        ]),
      ]),
    );
    expect(result.results.map(({ status }) => status)).toEqual([
      'missing',
      'duplicate',
      'non-labelable',
    ]);
    expect(result.observations.map(({ mapping, rule }) => [mapping, rule])).toEqual([
      ['mapped', 'html/label-for-target'],
      ['mapped', 'html/label-for-target'],
      ['mapped', 'html/label-for-target'],
    ]);
  });

  it('isolates repeated IDs by tree scope and document, and leaves unknown custom semantics unresolved', () => {
    const result = inspectAriaNativeLabelAssociation(
      input([
        document('one', [
          node('src/a.tsx', 1, { treeScope: 'a', labelable: 'unknown', labelFor: 'x' }),
          node('src/a.tsx', 2, { treeScope: 'b', id: 'x', labelable: 'yes' }),
          node('src/a.tsx', 3, { treeScope: 'a', id: 'x', labelable: 'unknown' }),
        ]),
        document('two', [node('src/b.tsx', 4, { treeScope: 'a', id: 'x', labelable: 'yes' })]),
      ]),
    );
    expect(result.results[0]?.status).toBe('unknown');
    expect(result.observations).toEqual([]);
  });

  it('returns unknown for missing IDs in incomplete or dynamic documents', () => {
    const result = inspectAriaNativeLabelAssociation(
      input([
        document(
          'partial',
          [node('src/a.tsx', 1, { treeScope: 'root', labelable: 'unknown', labelFor: 'later' })],
          { complete: false },
        ),
        document(
          'dynamic',
          [node('src/b.tsx', 2, { treeScope: 'root', labelable: 'unknown', labelFor: 'later' })],
          { dynamicContent: true },
        ),
      ]),
    );
    expect(result.results.map(({ status }) => status)).toEqual(['unknown', 'unknown']);
    expect(result.observations).toEqual([]);
  });

  it('rejects malformed or over-bound normalized inputs and reports absent mappings as unmapped', () => {
    const docs = [
      document('d', [
        node('src/a.tsx', 1, { treeScope: 'root', labelable: 'unknown', labelFor: 'missing' }),
      ]),
    ];
    const unmapped = inspectAriaNativeLabelAssociation(input(docs, []));
    expect(unmapped.observations[0]?.mapping).toBe('unmapped');
    expect(() =>
      inspectAriaNativeLabelAssociation(
        input([
          document('d', [
            node('src/a.tsx', 1, {
              treeScope: 'root',
              labelable: 'maybe' as 'unknown',
              labelFor: 'x',
            }),
          ]),
        ]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      inspectAriaNativeLabelAssociation(
        input(Array.from({ length: 201 }, (_, i) => document(`d${i}`, []))),
      ),
    ).toThrow('invalid normalized input');
  });
});
