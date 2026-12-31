import { describe, expect, it } from 'vitest';
import {
  ARIA_ROLE_CHANGE_IMPACT_VERSION,
  evaluateAriaRoleChangeImpact,
  type AriaRoleChangeElement,
  type AriaRoleChangeImpactInput,
} from '../src/aria-role-change-impact.js';

const mapping: AriaRoleChangeImpactInput['mapping'] = {
  version: 'accessfirst-aria-2',
  roles: [
    {
      role: 'button',
      required: [],
      prohibited: [{ name: 'aria-selected', wcag: ['4.1.2'] }],
    },
    {
      role: 'switch',
      required: [{ name: 'aria-checked', wcag: ['4.1.2'] }],
      prohibited: [{ name: 'aria-pressed', wcag: ['4.1.2'] }],
    },
    {
      role: 'checkbox',
      required: [{ name: 'aria-checked', wcag: ['4.1.2'] }],
      prohibited: [{ name: 'aria-pressed' }],
    },
    {
      role: 'tab',
      required: [],
      prohibited: [{ name: 'aria-label' }],
    },
  ],
};

const makeElement = (
  overrides: Partial<AriaRoleChangeElement> & Pick<AriaRoleChangeElement, 'role'>,
): AriaRoleChangeElement => ({
  document: 'app/settings.html',
  treeScope: 'document',
  elementId: 'toggle-1',
  location: { path: 'src/toggle.tsx', line: 12, column: 4 },
  observedAttributes: [],
  attributesComplete: true,
  ...overrides,
});

describe('ARIA role change impact', () => {
  it('exposes a stable module version', () => {
    expect(ARIA_ROLE_CHANGE_IMPACT_VERSION).toBe('1.0.0');
  });

  it('reports a retained attribute that becomes prohibited after an explicit role change', () => {
    const result = evaluateAriaRoleChangeImpact({
      mapping,
      base: [makeElement({ role: 'button', observedAttributes: ['aria-pressed'] })],
      head: [
        makeElement({
          role: 'switch',
          observedAttributes: ['aria-checked', 'aria-pressed'],
          location: { path: 'src/toggle.tsx', line: 18, column: 6 },
        }),
      ],
    });

    expect(result).toEqual({
      status: 'complete',
      mappingVersion: 'accessfirst-aria-2',
      observations: [
        {
          code: 'introduced_aria_role_change_violation',
          violation: 'prohibited_attribute',
          document: 'app/settings.html',
          treeScope: 'document',
          elementId: 'toggle-1',
          previousRole: 'button',
          role: 'switch',
          attribute: 'aria-pressed',
          location: { path: 'src/toggle.tsx', line: 18, column: 6 },
          wcag: ['4.1.2'],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
      incomplete: [],
      incompleteElements: 0,
      evidenceCeiling: 'static_tool',
    });
  });

  it('reports a newly missing required attribute when the role change adds a requirement', () => {
    const result = evaluateAriaRoleChangeImpact({
      mapping,
      base: [makeElement({ role: 'button', observedAttributes: [] })],
      head: [
        makeElement({
          role: 'switch',
          observedAttributes: [],
          location: { path: 'src/toggle.tsx', line: 24, column: 2 },
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.observations).toEqual([
      {
        code: 'introduced_aria_role_change_violation',
        violation: 'missing_required_attribute',
        document: 'app/settings.html',
        treeScope: 'document',
        elementId: 'toggle-1',
        previousRole: 'button',
        role: 'switch',
        attribute: 'aria-checked',
        location: { path: 'src/toggle.tsx', line: 24, column: 2 },
        wcag: ['4.1.2'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('does not report a violation that was already present on the base snapshot', () => {
    const result = evaluateAriaRoleChangeImpact({
      mapping,
      base: [makeElement({ role: 'checkbox', observedAttributes: ['aria-pressed'] })],
      head: [makeElement({ role: 'switch', observedAttributes: ['aria-pressed'] })],
    });

    expect(result).toEqual({
      status: 'complete',
      mappingVersion: 'accessfirst-aria-2',
      observations: [],
      incomplete: [],
      incompleteElements: 0,
      evidenceCeiling: 'static_tool',
    });
  });

  it('reports no violation for a corrected role change', () => {
    const result = evaluateAriaRoleChangeImpact({
      mapping,
      base: [makeElement({ role: 'switch', observedAttributes: ['aria-pressed'] })],
      head: [makeElement({ role: 'button', observedAttributes: ['aria-pressed'] })],
    });

    expect(result).toMatchObject({
      status: 'complete',
      observations: [],
      incomplete: [],
      incompleteElements: 0,
      evidenceCeiling: 'static_tool',
    });
  });

  it('pairs a moved element by identity regardless of array order or line number and reports head location', () => {
    const result = evaluateAriaRoleChangeImpact({
      mapping,
      base: [
        makeElement({
          elementId: 'other-el',
          role: 'button',
          location: { path: 'src/other.tsx', line: 10 },
          observedAttributes: [],
        }),
        makeElement({
          elementId: 'moved-el',
          role: 'button',
          location: { path: 'src/old-toggle.tsx', line: 10, column: 2 },
          observedAttributes: [],
        }),
      ],
      head: [
        makeElement({
          elementId: 'moved-el',
          role: 'switch',
          location: { path: 'src/components/new-toggle.tsx', line: 42, column: 8 },
          observedAttributes: [],
        }),
        makeElement({
          elementId: 'other-el',
          role: 'button',
          location: { path: 'src/other.tsx', line: 10 },
          observedAttributes: [],
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      elementId: 'moved-el',
      previousRole: 'button',
      role: 'switch',
      violation: 'missing_required_attribute',
      attribute: 'aria-checked',
      location: { path: 'src/components/new-toggle.tsx', line: 42, column: 8 },
      wcag: ['4.1.2'],
      evidenceLevel: 'static_tool',
    });
  });

  it('keeps identical element IDs in different tree scopes or documents completely separate', () => {
    const result = evaluateAriaRoleChangeImpact({
      mapping,
      base: [
        makeElement({
          document: 'app/page.html',
          treeScope: 'shadow:header',
          elementId: 'action',
          role: 'button',
          observedAttributes: ['aria-pressed'],
          location: { path: 'src/header.tsx', line: 5 },
        }),
        makeElement({
          document: 'app/page.html',
          treeScope: 'shadow:footer',
          elementId: 'action',
          role: 'button',
          observedAttributes: [],
          location: { path: 'src/footer.tsx', line: 9 },
        }),
      ],
      head: [
        makeElement({
          document: 'app/page.html',
          treeScope: 'shadow:header',
          elementId: 'action',
          role: 'switch',
          observedAttributes: ['aria-checked'],
          location: { path: 'src/header.tsx', line: 5 },
        }),
        makeElement({
          document: 'app/page.html',
          treeScope: 'shadow:footer',
          elementId: 'action',
          role: 'switch',
          observedAttributes: ['aria-pressed', 'aria-checked'],
          location: { path: 'src/footer.tsx', line: 9 },
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.observations).toEqual([
      {
        code: 'introduced_aria_role_change_violation',
        violation: 'prohibited_attribute',
        document: 'app/page.html',
        treeScope: 'shadow:footer',
        elementId: 'action',
        previousRole: 'button',
        role: 'switch',
        attribute: 'aria-pressed',
        location: { path: 'src/footer.tsx', line: 9 },
        wcag: ['4.1.2'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('does not pair identical IDs across different documents', () => {
    const result = evaluateAriaRoleChangeImpact({
      mapping,
      base: [
        makeElement({
          document: 'app/one.html',
          treeScope: 'document',
          elementId: 'same',
          role: 'button',
        }),
      ],
      head: [
        makeElement({
          document: 'app/two.html',
          treeScope: 'document',
          elementId: 'same',
          role: 'switch',
        }),
      ],
    });

    expect(result).toMatchObject({
      status: 'complete',
      observations: [],
      incomplete: [],
      incompleteElements: 0,
    });
  });

  it('handles unknown roles conservatively by marking incomplete and suppressing observations for that pair', () => {
    const result = evaluateAriaRoleChangeImpact({
      mapping,
      base: [makeElement({ role: 'mystery', observedAttributes: ['aria-pressed'] })],
      head: [makeElement({ role: 'switch', observedAttributes: ['aria-pressed'] })],
    });

    expect(result.status).toBe('incomplete');
    expect(result.observations).toEqual([]);
    expect(result.incomplete).toEqual([
      {
        reason: 'unknown_role',
        side: 'base',
        document: 'app/settings.html',
        treeScope: 'document',
        elementId: 'toggle-1',
        role: 'mystery',
        location: { path: 'src/toggle.tsx', line: 12, column: 4 },
      },
    ]);
    expect(result.incompleteElements).toBe(1);
  });

  it('handles duplicate identities conservatively without guessing a pairing', () => {
    const result = evaluateAriaRoleChangeImpact({
      mapping,
      base: [
        makeElement({
          role: 'button',
          location: { path: 'src/a.tsx', line: 1 },
          observedAttributes: [],
        }),
        makeElement({
          role: 'button',
          location: { path: 'src/a.tsx', line: 2 },
          observedAttributes: [],
        }),
      ],
      head: [
        makeElement({
          role: 'switch',
          location: { path: 'src/a.tsx', line: 1 },
          observedAttributes: [],
        }),
      ],
    });

    expect(result.status).toBe('incomplete');
    expect(result.observations).toEqual([]);
    expect(
      result.incomplete.map((entry) => [entry.reason, entry.side, entry.location.line]),
    ).toEqual([
      ['duplicate_identity', 'base', 1],
      ['duplicate_identity', 'base', 2],
    ]);
    expect(result.incompleteElements).toBe(2);
  });

  it('suppresses new violation claims when base attribute inventory is incomplete', () => {
    const result = evaluateAriaRoleChangeImpact({
      mapping,
      base: [
        makeElement({
          role: 'button',
          observedAttributes: [],
          attributesComplete: false,
        }),
      ],
      head: [
        makeElement({
          role: 'switch',
          observedAttributes: ['aria-pressed'],
          attributesComplete: true,
        }),
      ],
    });

    expect(result.status).toBe('incomplete');
    expect(result.observations).toEqual([]);
    expect(result.incomplete).toEqual([
      {
        reason: 'incomplete_attributes',
        side: 'base',
        document: 'app/settings.html',
        treeScope: 'document',
        elementId: 'toggle-1',
        role: 'button',
        location: { path: 'src/toggle.tsx', line: 12, column: 4 },
      },
    ]);
  });

  it('still reports a newly introduced prohibited attribute when base is complete and head is incomplete', () => {
    const result = evaluateAriaRoleChangeImpact({
      mapping,
      base: [
        makeElement({
          role: 'button',
          observedAttributes: ['aria-pressed'],
          attributesComplete: true,
        }),
      ],
      head: [
        makeElement({
          role: 'switch',
          observedAttributes: ['aria-pressed'],
          attributesComplete: false,
        }),
      ],
    });

    expect(result.status).toBe('incomplete');
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      violation: 'prohibited_attribute',
      attribute: 'aria-pressed',
      wcag: ['4.1.2'],
    });
    expect(result.incomplete).toEqual([
      {
        reason: 'incomplete_attributes',
        side: 'head',
        document: 'app/settings.html',
        treeScope: 'document',
        elementId: 'toggle-1',
        role: 'switch',
        location: { path: 'src/toggle.tsx', line: 12, column: 4 },
      },
    ]);
  });

  it('ignores elements whose role did not change and copies empty wcag arrays when unmapped', () => {
    const result = evaluateAriaRoleChangeImpact({
      mapping,
      base: [
        makeElement({
          elementId: 'unchanged',
          role: 'switch',
          observedAttributes: [],
        }),
        makeElement({
          elementId: 'changed',
          role: 'button',
          observedAttributes: ['aria-label'],
        }),
      ],
      head: [
        makeElement({
          elementId: 'unchanged',
          role: 'switch',
          observedAttributes: ['aria-pressed'],
        }),
        makeElement({
          elementId: 'changed',
          role: 'tab',
          observedAttributes: ['aria-label'],
        }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      elementId: 'changed',
      violation: 'prohibited_attribute',
      attribute: 'aria-label',
      wcag: [],
    });
  });

  it('rejects malformed identities and invalid inputs', () => {
    expect(() =>
      evaluateAriaRoleChangeImpact({
        mapping,
        base: [makeElement({ role: 'button', document: '../escape.html' })],
        head: [],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      evaluateAriaRoleChangeImpact({
        mapping,
        base: [makeElement({ role: 'button', treeScope: 'bad scope' })],
        head: [],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      evaluateAriaRoleChangeImpact({
        mapping,
        base: [makeElement({ role: 'button', elementId: '' })],
        head: [],
      }),
    ).toThrow('invalid normalized input');
  });
});
