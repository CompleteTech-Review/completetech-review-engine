import { describe, expect, it } from 'vitest';
import {
  evaluateAriaRoleStateContracts,
  type AriaRoleStateContractInput,
} from '../src/aria-role-state-contracts.js';

const mapping = {
  version: 'accessfirst-aria-2',
  roles: [
    {
      role: 'switch',
      required: [{ name: 'aria-checked', wcag: ['4.1.2'] }],
      prohibited: [{ name: 'aria-pressed' }],
    },
  ],
};
const element = (path: string, attributes: string[], attributesComplete = true) => ({
  role: 'switch',
  location: { path, line: 7, column: 3 },
  observedAttributes: attributes,
  attributesComplete,
});
const run = (
  elements: ReturnType<typeof element>[],
  rules: AriaRoleStateContractInput['mapping'] = mapping,
) => evaluateAriaRoleStateContracts({ mapping: rules, elements });

describe('ARIA role state contracts', () => {
  it('reports a missing required state only for a fully observed element', () => {
    expect(run([element('src/toggle.tsx', [])])).toMatchObject({
      status: 'complete',
      mappingVersion: 'accessfirst-aria-2',
      diagnostics: [
        {
          code: 'missing_required_attribute',
          role: 'switch',
          attribute: 'aria-checked',
          location: { path: 'src/toggle.tsx', line: 7, column: 3 },
          wcag: ['4.1.2'],
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    });
    expect(run([element('src/toggle.tsx', [], false)])).toMatchObject({
      status: 'incomplete',
      incompleteElements: 1,
      diagnostics: [],
    });
  });

  it('counts an explicitly observed false state as present and reports prohibited attributes', () => {
    expect(run([element('src/toggle.tsx', ['aria-checked', 'aria-pressed'])])).toMatchObject({
      status: 'complete',
      diagnostics: [{ code: 'prohibited_attribute', attribute: 'aria-pressed', wcag: [] }],
    });
  });

  it('keeps unknown roles distinct from incomplete attribute inventories', () => {
    const result = evaluateAriaRoleStateContracts({
      mapping,
      elements: [
        element('src/one.tsx', [], false),
        {
          role: 'mystery',
          location: { path: 'src/two.tsx', line: 2 },
          observedAttributes: [],
          attributesComplete: true,
        },
      ],
    });
    expect(result).toMatchObject({ status: 'incomplete', incompleteElements: 2 });
    expect(result.diagnostics.map(({ code, location }) => [code, location.path])).toEqual([
      ['unknown_role', 'src/two.tsx'],
    ]);
  });

  it('rejects contradictory required and prohibited rules for one role', () => {
    expect(() =>
      run([element('src/toggle.tsx', [])], {
        version: 'v1',
        roles: [
          {
            role: 'switch',
            required: [{ name: 'aria-checked' }],
            prohibited: [{ name: 'aria-checked' }],
          },
        ],
      }),
    ).toThrow('invalid normalized input');
  });

  it('preserves repeated role findings independently across files in stable order', () => {
    const result = run([element('z.tsx', []), element('a.tsx', [])]);
    expect(result.diagnostics.map(({ location }) => location.path)).toEqual(['a.tsx', 'z.tsx']);
  });
});
