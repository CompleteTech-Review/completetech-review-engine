import { describe, expect, it } from 'vitest';
import {
  estimateTokenCosts,
  normalizeLicenseObservations,
  type LicenseNormalizationInput,
  type LicenseObservation,
  type LicenseTree,
} from '../src/index.js';

const input = (): LicenseNormalizationInput => ({
  observations: [
    { name: 'widget', version: '1.0', expression: 'MIT' } satisfies LicenseObservation,
  ],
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
  it('exposes both license normalization and token cost estimation from the same entry point', () => {
    expect(normalizeLicenseObservations).toBeTypeOf('function');
    expect(estimateTokenCosts).toBeTypeOf('function');
  });

  it('exports the normalizer and its types through the package entry point', () => {
    const tree: LicenseTree = { type: 'license', id: 'MIT' };
    expect(normalizeLicenseObservations(input()).packages[0]?.tree).toEqual(tree);
  });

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

  it('snapshots provenance before reading observations', () => {
    let reads = 0;
    let toolReads = 0;
    let versionReads = 0;
    const data = input();
    const provenance = {
      get origin(): 'caller_claimed' | 'executed' {
        return ++reads < 3 ? 'caller_claimed' : 'executed';
      },
      get tool() {
        toolReads++;
        return 'fixture';
      },
      get version() {
        versionReads++;
        return '1';
      },
    };
    const result = normalizeLicenseObservations({ ...data, provenance });
    expect([reads, toolReads, versionReads]).toEqual([1, 1, 1]);
    expect(result.provenance.origin).toBe('caller_claimed');
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('uses one snapshot of each observation field for validation and output', () => {
    let reads = 0;
    let nameReads = 0;
    let versionReads = 0;
    const observation = {
      get name() {
        nameReads++;
        return 'widget';
      },
      get version() {
        versionReads++;
        return '1';
      },
      get expression() {
        return ++reads <= 4 ? 'MIT' : 'NONE';
      },
    };
    const result = normalizeLicenseObservations({ ...input(), observations: [observation] });
    expect([reads, nameReads, versionReads]).toEqual([1, 1, 1]);
    expect(result.packages[0]).toMatchObject({
      expression: 'MIT',
      status: 'normalized',
      tree: { type: 'license', id: 'MIT' },
    });
  });

  it.each(['observations', 'knownLicenses', 'knownExceptions'] as const)(
    'rejects invalid lengths for %s without coercion',
    (field) => {
      const data = input();
      let conversions = 0;
      const changingLength = { valueOf: () => (++conversions === 1 ? 0 : 1) };
      for (const length of [changingLength, -1, 0.5, NaN]) {
        const values = new Proxy(data[field], {
          get(target, key) {
            return key === 'length' ? length : Reflect.get(target, key);
          },
        });
        expect(() => normalizeLicenseObservations({ ...data, [field]: values })).toThrow(
          field === 'observations' ? 'invalid input' : 'invalid inventory',
        );
      }
      expect(conversions).toBe(0);
    },
  );

  it('only processes entries within the captured array lengths', () => {
    const observations = Array.from({ length: 2000 }, () => ({
      name: 'x',
      version: '1',
      expression: 'extra',
    }));
    const first = observations[0]!;
    Object.defineProperty(observations, 0, {
      get() {
        observations.push(first);
        return first;
      },
    });
    const knownLicenses = ['MIT'];
    Object.defineProperty(knownLicenses, 0, {
      get() {
        knownLicenses.push('extra');
        return 'MIT';
      },
    });
    const result = normalizeLicenseObservations({ ...input(), observations, knownLicenses });
    expect(result.packages).toHaveLength(2000);
    expect(knownLicenses).toHaveLength(2);
    expect(result.packages[0]?.status).toBe('unknown');
  });
});
