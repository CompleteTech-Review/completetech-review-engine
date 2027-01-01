import { describe, expect, it } from 'vitest';
import { mapAriaRuleEvidence, type AriaRuleMapping } from '../src/aria-rule-evidence.js';

const provenance = { status: 'executed' as const, tool: 'lint', toolVersion: '1.0' };
const mapping = (overrides: Partial<AriaRuleMapping> = {}): AriaRuleMapping => ({
  tool: 'lint',
  toolVersion: '1.0',
  rule: 'aria/name',
  findingType: 'aria',
  wcag: ['1.3.1'],
  ...overrides,
});
const observation = (overrides = {}) => ({
  rule: 'aria/name',
  location: { path: 'src/a.tsx', line: 4, column: 2 },
  ...overrides,
});

describe('ARIA rule evidence capture', () => {
  it('owns a previous mapping before reading a later rule', () => {
    const first = mapping();
    const later = Object.defineProperty(mapping({ rule: 'aria/other' }), 'rule', {
      get() {
        (first.wcag as string[]).splice(0, 1, '999.999.999');
        Object.defineProperty(first, 'findingType', { value: 'semantics' });
        return 'aria/other';
      },
    });
    const result = mapAriaRuleEvidence(provenance, { version: 'v1', rules: [first, later] }, [
      observation(),
    ]);
    expect(result.diagnostics[0]).toMatchObject({ findingType: 'aria', wcag: ['1.3.1'] });
  });

  it('captures location primitives before later observations can change them', () => {
    const first = observation();
    const later = Object.defineProperty(observation(), 'rule', {
      get() {
        first.location.path = '../outside';
        first.location.line = 0;
        return 'aria/name';
      },
    });
    const result = mapAriaRuleEvidence(provenance, { version: 'v1', rules: [mapping()] }, [
      first,
      later,
    ]);
    expect(result.diagnostics[0]?.location).toEqual({ path: 'src/a.tsx', line: 4, column: 2 });
  });

  it('rejects repeated criteria and sparse mappings, observations, and criteria', () => {
    const duplicate = mapping({ wcag: ['1.3.1', '1.3.1'] });
    expect(() =>
      mapAriaRuleEvidence(provenance, { version: 'v1', rules: [duplicate] }, []),
    ).toThrow('invalid normalized input');
    expect(() =>
      mapAriaRuleEvidence(provenance, { version: 'v1', rules: new Array(1) }, []),
    ).toThrow('invalid normalized input');
    expect(() =>
      mapAriaRuleEvidence(provenance, { version: 'v1', rules: [mapping()] }, new Array(1)),
    ).toThrow('invalid normalized input');
    const sparseCriteria = new Array(1) as string[];
    expect(() =>
      mapAriaRuleEvidence(
        provenance,
        { version: 'v1', rules: [mapping({ wcag: sparseCriteria })] },
        [],
      ),
    ).toThrow('invalid normalized input');
  });

  it('returns independent diagnostics and criteria after caller edits', () => {
    const source = mapping({ wcag: ['1.3.1', '4.1.2'] });
    const item = observation();
    const result = mapAriaRuleEvidence(provenance, { version: 'v1', rules: [source] }, [item]);
    (source.wcag as string[])[0] = '999.999.999';
    item.rule = 'changed/rule';
    item.location.path = 'changed.tsx';
    expect(result.diagnostics[0]).toMatchObject({
      rule: 'aria/name',
      location: { path: 'src/a.tsx', line: 4 },
      wcag: ['1.3.1', '4.1.2'],
    });
  });

  it('matches the same rule name only at the exact tool version', () => {
    const rules = [mapping(), mapping({ toolVersion: '2.0', wcag: ['4.1.2'] })];
    const result = mapAriaRuleEvidence(provenance, { version: 'v1', rules }, [observation()]);
    expect(result.diagnostics[0]?.wcag).toEqual(['1.3.1']);
    expect(
      mapAriaRuleEvidence({ ...provenance, toolVersion: '2.0' }, { version: 'v1', rules }, [
        observation(),
      ]).diagnostics[0]?.wcag,
    ).toEqual(['4.1.2']);
  });
});
