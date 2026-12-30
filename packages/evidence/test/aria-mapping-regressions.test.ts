import { describe, expect, it } from 'vitest';
import { compareAriaMappingRegressions } from '../src/aria-mapping-regressions.js';
import type { AriaObservation, AriaRuleMapping } from '../src/aria-rule-evidence.js';

const provenance = { status: 'executed' as const, tool: 'axe', toolVersion: '4.10.3' };
const mapping = (overrides: Partial<AriaRuleMapping> = {}): AriaRuleMapping => ({
  tool: 'axe',
  toolVersion: '4.10.3',
  rule: 'aria/name',
  findingType: 'aria',
  wcag: ['1.3.1', '4.1.2'],
  ...overrides,
});
const observation: AriaObservation = {
  rule: 'aria/name',
  location: { path: 'src/view.tsx', line: 12, column: 4 },
};
const compare = (
  before: readonly AriaRuleMapping[],
  after: readonly AriaRuleMapping[],
  obs: readonly AriaObservation[] = [observation],
) =>
  compareAriaMappingRegressions({
    provenance,
    before: { version: '2025.1', rules: before },
    after: { version: '2026.1', rules: after },
    observations: obs,
  });

describe('offline ARIA mapping regressions', () => {
  it('reports lost mappings, criteria and finding categories with exact checker, rule and locations', () => {
    const result = compare(
      [mapping(), mapping({ rule: 'aria/role', findingType: 'semantics', wcag: ['1.3.1'] })],
      [
        mapping({ wcag: ['4.1.2'] }),
        mapping({ rule: 'aria/role', findingType: 'aria', wcag: ['1.3.1'] }),
      ],
      [
        observation,
        { rule: 'aria/role', location: { path: 'src/other.tsx', line: 8 } },
        { rule: 'aria/name', location: { path: 'src/view.tsx', line: 12, column: 4 } },
      ],
    );
    expect(result.beforeMappingVersion).toBe('2025.1');
    expect(result.afterMappingVersion).toBe('2026.1');
    expect(result.diagnostics).toEqual([
      {
        checker: { tool: 'axe', toolVersion: '4.10.3' },
        rule: 'aria/name',
        location: observation.location,
        changes: [{ kind: 'criteria_lost', criteria: ['1.3.1'] }],
        before: { findingType: 'aria', wcag: ['1.3.1', '4.1.2'] },
        after: { findingType: 'aria', wcag: ['4.1.2'] },
        evidenceLevel: 'static_tool',
      },
      {
        checker: { tool: 'axe', toolVersion: '4.10.3' },
        rule: 'aria/role',
        location: { path: 'src/other.tsx', line: 8 },
        changes: [{ kind: 'finding_type_changed', from: 'semantics', to: 'aria' }],
        before: { findingType: 'semantics', wcag: ['1.3.1'] },
        after: { findingType: 'aria', wcag: ['1.3.1'] },
        evidenceLevel: 'static_tool',
      },
      {
        checker: { tool: 'axe', toolVersion: '4.10.3' },
        rule: 'aria/name',
        location: observation.location,
        changes: [{ kind: 'criteria_lost', criteria: ['1.3.1'] }],
        before: { findingType: 'aria', wcag: ['1.3.1', '4.1.2'] },
        after: { findingType: 'aria', wcag: ['4.1.2'] },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps reordered criteria and newly mapped rules out of regressions', () => {
    const result = compare(
      [mapping()],
      [mapping({ wcag: ['4.1.2', '1.3.1'] }), mapping({ rule: 'aria/new', wcag: ['2.4.7'] })],
      [observation, { rule: 'aria/new', location: { path: 'src/new.tsx', line: 2 } }],
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('reports a rule that becomes unmapped and keeps checker versions isolated', () => {
    const result = compare([mapping()], [], [observation]);
    expect(result.diagnostics).toEqual([
      {
        checker: { tool: 'axe', toolVersion: '4.10.3' },
        rule: 'aria/name',
        location: observation.location,
        changes: [{ kind: 'became_unmapped' }],
        before: { findingType: 'aria', wcag: ['1.3.1', '4.1.2'] },
        after: null,
        evidenceLevel: 'static_tool',
      },
    ]);
    const unrelated = compare(
      [mapping({ toolVersion: '4.9.0' })],
      [mapping({ toolVersion: '4.8.0' })],
    );
    expect(unrelated.diagnostics).toEqual([]);
  });

  it('rejects malformed and conflicting tables through the existing mapper', () => {
    expect(() => compare([mapping()], [mapping({ wcag: [] })])).toThrow('invalid normalized input');
    expect(() => compare([mapping(), mapping()], [mapping()])).toThrow('invalid normalized input');
    expect(() => compare([mapping()], [mapping({ findingType: 'keyboard' as never })])).toThrow(
      'invalid normalized input',
    );
  });
});
