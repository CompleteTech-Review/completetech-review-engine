import { describe, expect, it } from 'vitest';
import { evaluateAriaAccessibleNameCoverage } from '../src/aria-accessible-name-coverage.js';

const provenance = { status: 'executed' as const, tool: 'axe-core', toolVersion: '4.10.3' };
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: 'axe-core',
      toolVersion: '4.10.3',
      rule: 'button-name',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};
const control = {
  rule: 'button-name',
  nameRequired: true,
  nameStatus: 'missing' as const,
  location: { path: 'src/controls.tsx', line: 4 },
};
const changed = [{ path: 'src/controls.tsx', lines: [{ start: 1, end: 10 }] }];
const run = (p: unknown, m: unknown, o: unknown, c: unknown) =>
  evaluateAriaAccessibleNameCoverage(p as never, m as never, o as never, c as never);

describe('static accessible name coverage', () => {
  it('reports a confirmed missing name on an icon-only control through the ARIA mapper', () => {
    const result = run(provenance, mappings, [control], changed);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      rule: 'button-name',
      findingType: 'aria',
      mapping: 'mapped',
      wcag: ['4.1.2'],
      evidenceLevel: 'static_tool',
    });
  });

  it('accepts a resolved external label and does not infer from absent aria-label', () => {
    const observation = { ...control, nameStatus: 'resolved' };
    const input = [{ ...observation, labelSource: 'external-label', ariaLabel: undefined }];
    expect(run(provenance, mappings, input, changed).diagnostics).toEqual([]);
  });

  it('treats decorative content as no accessible name only when the checker confirms missing', () => {
    const decorative = { ...control, contentStatus: 'decorative-only' };
    expect(run(provenance, mappings, [decorative], changed).diagnostics).toHaveLength(1);
    expect(
      run(provenance, mappings, [{ ...decorative, nameStatus: 'indeterminate' }], changed)
        .diagnostics,
    ).toEqual([]);
  });

  it('does not turn unavailable or unsupported name computation into a failure', () => {
    const observations = [
      { ...control, nameStatus: 'unavailable' },
      { ...control, nameStatus: 'unsupported' },
    ];
    const result = run(provenance, mappings, observations, changed);
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toBe(2);
  });

  it('preserves duplicate confirmed observations', () => {
    const result = run(provenance, mappings, [control, control], changed);
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics[0]).toEqual(result.diagnostics[1]);
  });

  it('omits observations outside changed lines', () => {
    const result = run(
      provenance,
      mappings,
      [control, { ...control, location: { path: 'src/controls.tsx', line: 11 } }],
      changed,
    );
    expect(result.diagnostics).toHaveLength(1);
    expect(result.unchanged).toBe(1);
  });

  it('normalizes observation paths before matching and reporting', () => {
    const prefixed = { ...control, location: { ...control.location, path: './src/controls.tsx' } };
    const result = run(provenance, mappings, [prefixed], changed);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.location.path).toBe('src/controls.tsx');
    expect(result.unchanged).toBe(0);
    expect(
      run(provenance, mappings, [{ ...prefixed, nameStatus: 'indeterminate' }], changed),
    ).toMatchObject({ inconclusive: 1, unchanged: 0 });
  });

  it('keeps unknown rules unmapped and rejects checker version mismatch', () => {
    const unknown = { ...control, rule: 'custom/button-name' };
    expect(run(provenance, mappings, [unknown], changed).diagnostics[0]).toMatchObject({
      mapping: 'unmapped',
      wcag: [],
    });
    expect(() =>
      run({ ...provenance, toolVersion: '4.10.2' }, mappings, [control], changed),
    ).toThrow('invalid normalized input');
    const staleMapping = {
      ...mappings,
      rules: mappings.rules.map((rule) => ({ ...rule, toolVersion: '4.10.2' })),
    };
    expect(run(provenance, staleMapping, [control], changed).diagnostics[0]).toMatchObject({
      mapping: 'unmapped',
      wcag: [],
    });
  });

  it('requires explicit name-required and resolved status fields', () => {
    expect(() => run(provenance, mappings, [{ ...control, nameRequired: false }], changed)).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      run(provenance, mappings, [{ ...control, nameStatus: undefined }], changed),
    ).toThrow('invalid normalized input');
  });
});
