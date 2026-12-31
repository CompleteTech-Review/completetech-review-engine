import { describe, expect, it } from 'vitest';
import { evaluateAriaRequiredContext } from '../src/aria-required-context.js';

const mapping = {
  version: 'accessfirst-context-1',
  roles: [{ role: 'option', allowedAncestorRoles: ['listbox', 'group'], wcag: ['1.3.1'] }],
};
const node = (identity: string, role: string, parentIdentity: string | null, line = 1) => ({
  identity,
  role,
  parentIdentity,
  location: { path: 'src/options.tsx', line, column: 2 },
});
const doc = (id: string, nodes: ReturnType<typeof node>[], complete = true) => ({
  id,
  complete,
  dynamicContent: false,
  nodes,
});
const run = (documents: ReturnType<typeof doc>[], rules = mapping) =>
  evaluateAriaRequiredContext({ mapping: rules, documents });

describe('ARIA required context', () => {
  it('accepts direct and nested valid parent roles', () => {
    expect(
      run([doc('one', [node('option', 'option', 'list'), node('list', 'listbox', null)])])
        .diagnostics,
    ).toEqual([]);
    expect(
      run([
        doc('two', [
          node('option', 'option', 'group'),
          node('group', 'group', 'list'),
          node('list', 'listbox', null),
        ]),
      ]).diagnostics,
    ).toEqual([]);
  });

  it('does not treat an unrelated sibling as context and reports only a complete orphan', () => {
    const result = run([
      doc('orphan', [
        node('option', 'option', 'section', 7),
        node('unrelated', 'listbox', null),
        node('section', 'section', null),
      ]),
    ]);
    expect(result).toMatchObject({
      validatorVersion: '1.0.0',
      mappingVersion: 'accessfirst-context-1',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'missing_required_context',
          document: 'orphan',
          identity: 'option',
          role: 'option',
          location: { path: 'src/options.tsx', line: 7, column: 2 },
          wcag: ['1.3.1'],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
    });
  });

  it('accepts every alternative allowed role', () => {
    expect(
      run([
        doc('listbox', [node('o1', 'option', 'p1'), node('p1', 'listbox', null)]),
        doc('group', [node('o2', 'option', 'p2'), node('p2', 'group', null)]),
      ]).diagnostics,
    ).toEqual([]);
  });

  it('scopes repeated identities to separate documents', () => {
    const result = run([
      doc('valid', [node('same', 'option', 'parent'), node('parent', 'listbox', null)]),
      doc('orphan', [node('same', 'option', null, 3)]),
    ]);
    expect(result.diagnostics.map(({ document, identity }) => [document, identity])).toEqual([
      ['orphan', 'same'],
    ]);
  });

  it('marks incomplete ancestry, ambiguous ownership, cycles and incomplete documents inconclusive', () => {
    const result = run([
      doc('missing', [node('o1', 'option', 'absent')]),
      doc('ambiguous', [
        node('o2', 'option', 'dup'),
        node('dup', 'section', null),
        node('dup', 'section', null),
      ]),
      doc('cycle', [node('o3', 'option', 'c'), node('c', 'section', 'o3')]),
      doc('partial', [node('o4', 'option', null)], false),
    ]);
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toBe(4);
  });

  it('stops at the ancestor traversal bound without reporting an orphan', () => {
    const nodes = [node('deep-option', 'option', 'ancestor-0')];
    for (let index = 0; index < 130; index++)
      nodes.push(
        node(`ancestor-${index}`, 'section', index === 129 ? null : `ancestor-${index + 1}`),
      );
    const result = run([doc('deep', nodes)]);
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toBe(1);
  });

  it('uses only WCAG references supplied by the mapping and returns deterministic order', () => {
    const rules = {
      version: 'mapping-v2',
      roles: [{ role: 'option', allowedAncestorRoles: ['listbox'], wcag: [] }],
    };
    const result = run(
      [doc('d', [node('z', 'option', null, 9), node('a', 'option', null, 2)])],
      rules,
    );
    expect(result.diagnostics.map(({ identity, wcag }) => [identity, wcag])).toEqual([
      ['a', []],
      ['z', []],
    ]);
  });

  it('rejects invalid mappings and inputs without echoing their content', () => {
    expect(() => run([doc('bad', [node('../unsafe', 'option', null)])])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      run([], { version: 'v1', roles: [{ role: 'option', allowedAncestorRoles: [], wcag: [] }] }),
    ).toThrow('invalid normalized input');
    expect(() => run([doc('dup', []), doc('dup', [])])).toThrow('invalid normalized input');
  });
});
