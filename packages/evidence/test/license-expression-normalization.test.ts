import { describe, expect, it } from 'vitest';
import { normalizeLicenseObservations } from '../src/license-expression-normalization.js';

const input = () => ({
  observations: [{ name: 'widget', version: '1.0', expression: 'MIT' }],
  knownLicenses: ['MIT', 'Apache-2.0', 'GPL-2.0-only'],
  knownExceptions: ['Classpath-exception-2.0'],
  provenance: { origin: 'executed' as const, tool: 'fixture', version: '1' },
});

function expression(value: string) {
  return normalizeLicenseObservations({
    ...input(),
    observations: [{ name: 'widget', version: '1.0', expression: value }],
  }).packages[0]!;
}

describe('offline license expression normalization', () => {
  it('preserves precedence, grouping, and WITH attachment through a round trip', () => {
    for (const text of [
      'MIT OR Apache-2.0 AND GPL-2.0-only WITH Classpath-exception-2.0',
      '(MIT OR Apache-2.0) AND GPL-2.0-only',
      'MIT AND (Apache-2.0 OR GPL-2.0-only)',
      'MIT OR (Apache-2.0 OR GPL-2.0-only)',
    ]) {
      const first = expression(text);
      expect(first.status).toBe('normalized');
      expect(expression(first.normalized!).tree).toEqual(first.tree);
    }
    expect(expression('(MIT OR Apache-2.0) AND GPL-2.0-only').normalized).toBe(
      '(MIT OR Apache-2.0) AND GPL-2.0-only',
    );
  });

  it('makes unknown identifiers explicit without treating them as known', () => {
    const result = expression('Unknown OR MIT WITH Mystery');
    expect(result.status).toBe('unknown');
    expect(result.diagnostics).toEqual([
      { code: 'unknown-license', identifier: 'Unknown' },
      { code: 'unknown-exception', identifier: 'Mystery' },
    ]);
    expect(result.normalized).toBe('Unknown OR MIT WITH Mystery');
  });

  it.each([
    '',
    'MIT AND',
    'MIT OR OR Apache-2.0',
    '(MIT OR Apache-2.0) WITH Classpath-exception-2.0',
    'MIT WITH Classpath-exception-2.0 WITH Mystery',
    'MIT Apache-2.0',
    'MIT+',
    'LicenseRef-local',
    'MIT and Apache-2.0',
    'NONE',
    'MIT / Apache-2.0',
    '(MIT',
  ])('keeps unsupported or invalid syntax explicit: %s', (text) => {
    const result = expression(text);
    expect(result.status).toBe('unsupported');
    expect(result.normalized).toBeNull();
    expect(result.tree).toBeNull();
    expect(result.diagnostics).toEqual([{ code: 'unsupported-syntax' }]);
  });

  it('bounds nesting and retains separate versions and observation order', () => {
    expect(expression(`${'('.repeat(33)}MIT${')'.repeat(33)}`).status).toBe('unsupported');
    const result = normalizeLicenseObservations({
      ...input(),
      observations: [
        { name: 'widget', version: '1', expression: 'MIT' },
        { name: 'widget', version: '2', expression: 'Apache-2.0' },
      ],
    });
    expect(result.packages.map((p) => [p.name, p.version, p.normalized])).toEqual([
      ['widget', '1', 'MIT'],
      ['widget', '2', 'Apache-2.0'],
    ]);
  });

  it('keeps provenance separate and never promotes unverified claims', () => {
    for (const [origin, level] of [
      ['executed', 'static_tool'],
      ['caller_claimed', 'model_inferred'],
      ['model_inferred', 'model_inferred'],
    ] as const) {
      const result = normalizeLicenseObservations({
        ...input(),
        provenance: { ...input().provenance, origin },
      });
      expect(result.evidenceLevel).toBe(level);
      expect(result.provenance.origin).toBe(origin);
      expect(result.packages[0]).not.toHaveProperty('provenance');
      expect(result.packages[0]).not.toHaveProperty('evidenceLevel');
    }
  });

  it('rejects invalid and excessive input without mutating it', () => {
    const data = input();
    const before = structuredClone(data);
    normalizeLicenseObservations(data);
    expect(data).toEqual(before);
    expect(() => normalizeLicenseObservations({ ...data, observations: new Array(1) })).toThrow();
    expect(() =>
      normalizeLicenseObservations({ ...data, knownLicenses: ['MIT', 'MIT'] }),
    ).toThrow();
    expect(() => normalizeLicenseObservations({ ...data, knownExceptions: ['bad id'] })).toThrow();
    expect(() =>
      normalizeLicenseObservations({
        ...data,
        observations: [{ name: '', version: '1', expression: 'MIT' }],
      }),
    ).toThrow();
    expect(() =>
      normalizeLicenseObservations({
        ...data,
        observations: [{ name: 'x', version: '1', expression: 'a'.repeat(8193) }],
      }),
    ).toThrow();
  });
});
