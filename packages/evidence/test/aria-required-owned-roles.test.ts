import { describe, expect, it } from 'vitest';
import { evaluateAriaRequiredOwnedRoles } from '../src/aria-required-owned-roles.js';

const mapping = {
  version: 'aria-owned-roles-1',
  composites: [
    {
      role: 'listbox',
      alternatives: [
        { roles: ['option'], wcag: ['4.1.2'] },
        { roles: ['group', 'option'], wcag: ['4.1.2'] },
      ],
    },
  ],
};
const tree = (nodes: ReturnType<typeof node>[]) => ({ rootId: 'list', nodes });
const node = (id: string, role: string, ownedChildren: string[] = [], extra = {}) => ({
  id,
  role,
  ownedChildren,
  childrenComplete: true,
  ...extra,
});
const run = (snapshot: ReturnType<typeof tree>) =>
  evaluateAriaRequiredOwnedRoles({ mapping, tree: snapshot });

describe('required owned ARIA roles', () => {
  it('reports both alternatives for an empty listbox with versioned static evidence', () => {
    expect(run(tree([node('list', 'listbox')]))).toMatchObject({
      validatorVersion: '1.0.0',
      mappingVersion: 'aria-owned-roles-1',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        { ownerId: 'list', alternative: ['group', 'option'], wcag: ['4.1.2'] },
        { ownerId: 'list', alternative: ['option'], wcag: ['4.1.2'], evidenceLevel: 'static_tool' },
      ],
    });
  });

  it('accepts direct and nested valid alternatives using resolved ownership', () => {
    expect(
      run(tree([node('list', 'listbox', ['opt']), node('opt', 'option')])).diagnostics,
    ).toEqual([]);
    expect(
      run(
        tree([
          node('list', 'listbox', ['grp']),
          node('grp', 'group', ['opt']),
          node('opt', 'option'),
        ]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('does not count unrelated descendants or children owned by another composite', () => {
    const unrelated = tree([
      node('list', 'listbox', ['box']),
      node('box', 'generic', ['opt']),
      node('opt', 'option'),
    ]);
    expect(run(unrelated).diagnostics).toHaveLength(2);
    const competingOwner = tree([
      node('list', 'listbox', ['nested']),
      node('nested', 'listbox', ['opt']),
      node('opt', 'option'),
    ]);
    expect(run(competingOwner).diagnostics.filter((item) => item.ownerId === 'list')).toHaveLength(
      2,
    );
  });

  it('keeps omissions unconfirmed below incomplete or busy subtrees', () => {
    for (const extra of [{ childrenComplete: false }, { busy: true }]) {
      expect(run(tree([node('list', 'listbox', [], extra)])).diagnostics).toEqual([]);
      expect(run(tree([node('list', 'listbox', [], extra)])).status).toBe('incomplete');
    }
  });

  it('rejects cycles, dangling ownership and malformed bounded inputs', () => {
    expect(() =>
      run(tree([node('list', 'listbox', ['grp']), node('grp', 'group', ['list'])])),
    ).toThrow('invalid normalized input');
    expect(() => run(tree([node('list', 'listbox', ['absent'])]))).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      evaluateAriaRequiredOwnedRoles({ mapping, tree: { rootId: 'x', nodes: [] } }),
    ).toThrow('invalid normalized input');
  });
});
