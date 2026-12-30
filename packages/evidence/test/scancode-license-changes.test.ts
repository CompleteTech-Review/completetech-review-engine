import { describe, expect, it } from 'vitest';
import { reconcileScanCodeLicenseInventory } from '../src/scancode-license-inventory.js';
import { compareScanCodeLicenseInventories } from '../src/scancode-license-changes.js';

const inventory = (
  expression: string | null,
  options: {
    version?: string;
    origin?: 'executed' | 'caller_claimed' | 'model_inferred';
    rows?: string[];
  } = {},
) => {
  const version = options.version ?? '1.0.0';
  return reconcileScanCodeLicenseInventory({
    reviewedPackages: [{ name: 'widget', version }],
    scanRows: (options.rows ?? (expression === null ? [] : [expression])).map(
      (detectedLicenseExpression) => ({
        name: 'widget',
        version,
        detectedLicenseExpression,
      }),
    ),
    knownLicenses: ['MIT', 'Apache-2.0', 'GPL-2.0-only'],
    knownExceptions: ['Classpath-exception-2.0', 'LLVM-exception'],
    provenance: {
      origin: options.origin ?? 'executed',
      tool: 'scancode-toolkit',
      version: '32.2.1',
    },
  });
};

const compare = (before: ReturnType<typeof inventory>, after: ReturnType<typeof inventory>) =>
  compareScanCodeLicenseInventories({ before, after });

describe('ScanCode license inventory changes', () => {
  it('normalizes whitespace and duplicate observations without reporting a change', () => {
    const result = compare(inventory('MIT', { rows: ['MIT', 'MIT'] }), inventory('  MIT  '));
    expect(result.expressionChanges).toEqual([]);
    expect(result.coverageLosses).toEqual([]);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('reports added or removed WITH exceptions as expression changes', () => {
    expect(
      compare(inventory('GPL-2.0-only'), inventory('GPL-2.0-only WITH LLVM-exception'))
        .expressionChanges,
    ).toEqual([
      {
        name: 'widget',
        version: '1.0.0',
        before: 'GPL-2.0-only',
        after: 'GPL-2.0-only WITH LLVM-exception',
      },
    ]);
    expect(
      compare(inventory('GPL-2.0-only WITH LLVM-exception'), inventory('GPL-2.0-only'))
        .expressionChanges,
    ).toHaveLength(1);
  });

  it('preserves changed grouping in normalized expressions', () => {
    const result = compare(
      inventory('(MIT OR Apache-2.0) AND GPL-2.0-only'),
      inventory('MIT OR (Apache-2.0 AND GPL-2.0-only)'),
    );
    expect(result.expressionChanges[0]).toEqual({
      name: 'widget',
      version: '1.0.0',
      before: '(MIT OR Apache-2.0) AND GPL-2.0-only',
      after: 'MIT OR Apache-2.0 AND GPL-2.0-only',
    });
  });

  it('reports loss of usable coverage without treating unknown, unsupported, conflict, or missing as a match', () => {
    const before = inventory('MIT');
    for (const after of [
      inventory(null),
      inventory('Mystery'),
      inventory('LicenseRef-custom'),
      inventory(null, { rows: ['MIT', 'Apache-2.0'] }),
    ]) {
      const result = compare(before, after);
      expect(result.expressionChanges).toEqual([]);
      expect(result.coverageLosses).toEqual([{ name: 'widget', version: '1.0.0', before: 'MIT' }]);
    }
  });

  it('keeps weaker evidence from either snapshot', () => {
    expect(
      compare(inventory('MIT'), inventory('MIT', { origin: 'caller_claimed' })).evidenceLevel,
    ).toBe('model_inferred');
    expect(
      compare(inventory('MIT', { origin: 'model_inferred' }), inventory('MIT')).evidenceLevel,
    ).toBe('model_inferred');
  });

  it('does not compare a different package version', () => {
    expect(
      compare(
        inventory('MIT', { version: '1.0.0' }),
        inventory('Apache-2.0', { version: '2.0.0' }),
      ),
    ).toMatchObject({ expressionChanges: [], coverageLosses: [] });
  });

  it('rejects snapshots from incompatible normalizers or ScanCode versions', () => {
    const before = inventory('MIT');
    expect(() => compare(before, { ...inventory('MIT'), normalizerVersion: '2.0.0' })).toThrow(
      'incompatible snapshots',
    );
    expect(() =>
      compare(before, {
        ...inventory('MIT'),
        provenance: { ...before.provenance, version: '32.3.0' },
      }),
    ).toThrow('incompatible snapshots');
  });

  it('sorts package identities deterministically', () => {
    const make = (order: string[], expression: string) =>
      reconcileScanCodeLicenseInventory({
        reviewedPackages: order.map((name) => ({ name, version: '1' })),
        scanRows: order.map((name) => ({
          name,
          version: '1',
          detectedLicenseExpression: expression,
        })),
        knownLicenses: ['MIT', 'Apache-2.0'],
        knownExceptions: [],
        provenance: { origin: 'executed', tool: 'scancode-toolkit', version: '32.2.1' },
      });
    const result = compare(make(['z', 'a'], 'MIT'), make(['a', 'z'], 'Apache-2.0'));
    expect(result.expressionChanges.map(({ name }) => name)).toEqual(['a', 'z']);
    expect(result).toEqual(compare(make(['a', 'z'], 'MIT'), make(['z', 'a'], 'Apache-2.0')));
  });
});
