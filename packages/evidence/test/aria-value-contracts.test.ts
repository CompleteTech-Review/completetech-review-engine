import { describe, expect, it } from 'vitest';
import { checkAriaValueContracts } from '../src/aria-value-contracts.js';

const provenance = {
  status: 'executed' as const,
  tool: 'accessfirst-normalizer',
  toolVersion: '1.0.0',
};
const inventory = {
  version: 'aria-inventory-1',
  contracts: [
    {
      attribute: 'aria-haspopup',
      role: 'button',
      kind: 'token-list' as const,
      allowedTokens: ['false', 'true', 'menu', 'dialog'],
      rule: 'aria/value',
    },
    {
      attribute: 'aria-expanded',
      role: 'button',
      kind: 'token' as const,
      allowedTokens: ['true', 'false'],
      rule: 'aria/value',
    },
  ],
};
const mappings = {
  version: 'accessfirst-map-1',
  rules: [
    {
      tool: provenance.tool,
      toolVersion: provenance.toolVersion,
      rule: 'aria/value',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};
const observation = (
  value: { kind: 'literal'; text: string } | { kind: 'dynamic' },
  role: string | null = 'button',
) => ({
  attribute: 'aria-haspopup',
  role,
  value,
  location: { path: 'src/view.tsx', line: 12, column: 4 },
});
const run = (
  observations: ReturnType<typeof observation>[],
  overrides: Record<string, unknown> = {},
) =>
  checkAriaValueContracts({
    provenance,
    inventoryVersion: inventory.version,
    inventory,
    mappings,
    observations,
    ...overrides,
  });

describe('static ARIA value contracts', () => {
  it('reports an invalid literal with its location and mapped Tier 0 evidence', () => {
    expect(run([observation({ kind: 'literal', text: 'window' })]).diagnostics[0]).toEqual({
      attribute: 'aria-haspopup',
      role: 'button',
      location: { path: 'src/view.tsx', line: 12, column: 4 },
      status: 'invalid',
      invalidTokens: ['window'],
      mapping: 'mapped',
      findingType: 'aria',
      wcag: ['4.1.2'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  });

  it('checks each token in a mixed token list', () => {
    expect(
      run([observation({ kind: 'literal', text: 'menu dialog' })]).diagnostics[0],
    ).toMatchObject({ status: 'valid', wcag: ['4.1.2'] });
    expect(
      run([observation({ kind: 'literal', text: 'menu window' })]).diagnostics[0],
    ).toMatchObject({ status: 'invalid', invalidTokens: ['window'] });
  });

  it('leaves unsupported roles, dynamic values, missing mappings, and version mismatches inconclusive', () => {
    expect(
      run([observation({ kind: 'literal', text: 'menu' }, 'custom-widget')]).diagnostics[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'unknown_contract' });
    expect(run([observation({ kind: 'dynamic' })]).diagnostics[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'dynamic_value',
    });
    expect(
      run([observation({ kind: 'literal', text: 'menu' })], {
        mappings: { version: 'accessfirst-map-1', rules: [] },
      }).diagnostics[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'missing_wcag_mapping' });
    expect(
      run([observation({ kind: 'literal', text: 'menu' })], {
        inventoryVersion: 'aria-inventory-old',
      }).diagnostics[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'version_mismatch' });
  });

  it('keeps unresolved role separate from an unsupported role', () => {
    expect(
      run([observation({ kind: 'literal', text: 'menu' }, null)]).diagnostics[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'unresolved_role' });
  });

  it('rejects literal values over the documented limit before evaluation', () => {
    expect(() => run([observation({ kind: 'literal', text: 'menu '.repeat(820) })])).toThrow(
      'invalid normalized input',
    );
  });

  it('returns only the location fields recognized by the ARIA evidence mapper', () => {
    const item = observation({ kind: 'literal', text: 'menu' });
    const result = run([
      { ...item, location: { ...item.location, extra: 'raw report metadata' } as never },
    ]);

    expect(result.diagnostics[0]?.location).toEqual({
      path: 'src/view.tsx',
      line: 12,
      column: 4,
    });
  });

  it('accepts scoped and punctuated tool identities supported by the evidence mapper', () => {
    const scopedProvenance = { ...provenance, tool: '@vendor/aria-lint' };
    const scopedMappings = {
      ...mappings,
      rules: mappings.rules.map((mapping) => ({ ...mapping, tool: scopedProvenance.tool })),
    };
    const result = run([observation({ kind: 'literal', text: 'menu' })], {
      provenance: scopedProvenance,
      mappings: scopedMappings,
    });

    expect(result.diagnostics[0]).toMatchObject({ status: 'valid', mapping: 'mapped' });
  });
});
