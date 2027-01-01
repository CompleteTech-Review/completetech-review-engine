import { describe, expect, it } from 'vitest';
import { checkAriaRequiredRoleProperties } from '../src/aria-required-role-properties.js';

const provenance = { status: 'executed' as const, tool: 'aria-check', toolVersion: '2.1.0' };
const inventory = {
  version: 'roles-2026.1',
  mappingVersion: 'wcag-2026.1',
  rules: [
    { role: 'checkbox', property: 'aria-checked', rule: 'aria/checkbox-checked' },
    { role: 'button', property: 'aria-label', rule: 'aria/button-label' },
  ],
};
const mappings = {
  version: 'wcag-2026.1',
  rules: [
    {
      tool: 'aria-check',
      toolVersion: '2.1.0',
      rule: 'aria/checkbox-checked',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};
const element = {
  id: 'same',
  path: 'src/a.tsx',
  line: 4,
  role: { status: 'resolved' as const, name: 'checkbox' },
  attributes: { complete: true, entries: [] },
};
const run = (input: unknown) => checkAriaRequiredRoleProperties(input as never);

describe('ARIA required role properties', () => {
  it('reports a definitely absent required property with mapped evidence', () => {
    const result = checkAriaRequiredRoleProperties({
      provenance,
      inventory,
      mappings,
      elements: [element],
    });
    expect(result.observations).toEqual([
      {
        elementId: 'same',
        path: 'src/a.tsx',
        line: 4,
        role: 'checkbox',
        property: 'aria-checked',
        status: 'missing',
        evidence: expect.objectContaining({
          rule: 'aria/checkbox-checked',
          mapping: 'mapped',
          wcag: ['4.1.2'],
          evidenceLevel: 'static_tool',
        }),
      },
    ]);
  });

  it('treats a statically present false value as present and dynamic values as unknown', () => {
    const result = checkAriaRequiredRoleProperties({
      provenance,
      inventory,
      mappings,
      elements: [
        {
          ...element,
          attributes: { complete: true, entries: [{ name: 'aria-checked', valueKind: 'static' }] },
        },
        {
          ...element,
          id: 'dynamic',
          attributes: { complete: true, entries: [{ name: 'aria-checked', valueKind: 'dynamic' }] },
        },
      ],
    });
    expect(result.observations.map(({ status }) => status)).toEqual(['present', 'unknown']);
    expect(result.observations[0]?.evidence).toBeUndefined();
    expect(result.observations[1]?.evidence).toBeUndefined();
  });

  it('marks absent properties unknown when props are dynamic or attribute enumeration is incomplete', () => {
    const result = checkAriaRequiredRoleProperties({
      provenance,
      inventory,
      mappings,
      elements: [{ ...element, attributes: { complete: false, entries: [] } }],
    });
    expect(result.observations[0]?.status).toBe('unknown');
    expect(result.observations[0]?.reason).toBe('incomplete-attributes');
  });

  it('does not resolve ambiguous roles and scopes repeated IDs by file', () => {
    const result = checkAriaRequiredRoleProperties({
      provenance,
      inventory,
      mappings,
      elements: [
        { ...element, role: { status: 'ambiguous' as const, candidates: ['checkbox', 'button'] } },
        { ...element, path: 'src/b.tsx' },
      ],
    });
    expect(result.observations.map((o) => [o.path, o.role, o.status])).toEqual([
      ['src/a.tsx', 'button', 'unknown'],
      ['src/a.tsx', 'checkbox', 'unknown'],
      ['src/b.tsx', 'checkbox', 'missing'],
    ]);
  });

  it('preserves unmapped rules and rejects incompatible mapping versions', () => {
    const result = checkAriaRequiredRoleProperties({
      provenance,
      inventory,
      mappings,
      elements: [{ ...element, role: { status: 'resolved', name: 'button' } }],
    });
    expect(result.observations[0]).toMatchObject({
      status: 'missing',
      evidence: { mapping: 'unmapped', wcag: [] },
    });
    expect(() =>
      run({
        provenance,
        inventory,
        mappings: { ...mappings, version: 'other' },
        elements: [element],
      }),
    ).toThrow('incompatible mapping versions');
  });
});
