import { describe, expect, it } from 'vitest';
import {
  SCANCODE_LICENSE_INVENTORY_VERSION,
  reconcileScanCodeLicenseInventory,
  type ScanCodeLicenseInventoryInput,
} from '../src/scancode-license-inventory.js';

const baseInput = (): ScanCodeLicenseInventoryInput => ({
  reviewedPackages: [{ name: 'widget', version: '1.0.0' }],
  scanRows: [{ name: 'widget', version: '1.0.0', detectedLicenseExpression: 'MIT' }],
  knownLicenses: ['MIT', 'Apache-2.0', 'GPL-2.0-only'],
  knownExceptions: ['Classpath-exception-2.0'],
  provenance: { origin: 'executed', tool: 'scancode-toolkit', version: '32.2.1' },
});

describe('ScanCode package license inventory reconciliation', () => {
  it('exposes a versioned offline reconciler', () => {
    expect(SCANCODE_LICENSE_INVENTORY_VERSION).toBe('1.0.0');
    expect(reconcileScanCodeLicenseInventory).toBeTypeOf('function');
  });

  it('normalizes a compound expression with an exception through normalizeLicenseObservations', () => {
    const result = reconcileScanCodeLicenseInventory({
      ...baseInput(),
      scanRows: [
        {
          name: 'widget',
          version: '1.0.0',
          detectedLicenseExpression:
            '(MIT OR Apache-2.0) AND GPL-2.0-only WITH Classpath-exception-2.0',
        },
      ],
    });

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.normalizerVersion).toBe('1.0.0');
    expect(result.provenance).toEqual({
      origin: 'executed',
      tool: 'scancode-toolkit',
      version: '32.2.1',
    });
    expect(result.packages).toEqual([
      {
        name: 'widget',
        version: '1.0.0',
        status: 'normalized',
        scanRowCount: 1,
        duplicateRowCount: 0,
        detectedExpressions: ['(MIT OR Apache-2.0) AND GPL-2.0-only WITH Classpath-exception-2.0'],
        normalized: '(MIT OR Apache-2.0) AND GPL-2.0-only WITH Classpath-exception-2.0',
        tree: {
          type: 'and',
          left: {
            type: 'or',
            left: { type: 'license', id: 'MIT' },
            right: { type: 'license', id: 'Apache-2.0' },
          },
          right: {
            type: 'with',
            license: { type: 'license', id: 'GPL-2.0-only' },
            exception: 'Classpath-exception-2.0',
          },
        },
        diagnostics: [],
      },
    ]);
    expect(result.summary).toEqual({
      reviewedCount: 1,
      normalizedCount: 1,
      unknownCount: 0,
      unsupportedCount: 0,
      conflictCount: 0,
      missingCount: 0,
      scanRowCount: 1,
      duplicateRowCount: 0,
      unmatchedScanRowCount: 0,
    });
  });

  it('collapses duplicate scan rows with the same exact expression', () => {
    const result = reconcileScanCodeLicenseInventory({
      ...baseInput(),
      scanRows: [
        { name: 'widget', version: '1.0.0', detectedLicenseExpression: 'MIT' },
        { name: 'widget', version: '1.0.0', detectedLicenseExpression: 'MIT' },
        { name: 'widget', version: '1.0.0', detectedLicenseExpression: 'MIT' },
      ],
    });

    expect(result.packages[0]).toMatchObject({
      status: 'normalized',
      scanRowCount: 3,
      duplicateRowCount: 2,
      detectedExpressions: ['MIT'],
      normalized: 'MIT',
      diagnostics: [],
    });
    expect(result.summary).toMatchObject({
      reviewedCount: 1,
      normalizedCount: 1,
      scanRowCount: 3,
      duplicateRowCount: 2,
    });
  });

  it('distinguishes conflicting detected expressions without choosing one', () => {
    const result = reconcileScanCodeLicenseInventory({
      ...baseInput(),
      scanRows: [
        { name: 'widget', version: '1.0.0', detectedLicenseExpression: 'MIT' },
        { name: 'widget', version: '1.0.0', detectedLicenseExpression: 'Apache-2.0' },
        { name: 'widget', version: '1.0.0', detectedLicenseExpression: 'MIT' },
      ],
    });

    expect(result.packages[0]).toEqual({
      name: 'widget',
      version: '1.0.0',
      status: 'conflict',
      scanRowCount: 3,
      duplicateRowCount: 1,
      detectedExpressions: ['MIT', 'Apache-2.0'],
      normalized: null,
      tree: null,
      diagnostics: [{ code: 'conflicting-expressions', expressions: ['MIT', 'Apache-2.0'] }],
    });
    expect(result.summary).toMatchObject({
      conflictCount: 1,
      normalizedCount: 0,
      scanRowCount: 3,
      duplicateRowCount: 1,
    });
  });

  it('preserves multiple versions and missing packages without conflating them', () => {
    const result = reconcileScanCodeLicenseInventory({
      ...baseInput(),
      reviewedPackages: [
        { name: 'widget', version: '1.0.0' },
        { name: 'widget', version: '2.0.0' },
        { name: 'widget', version: '3.0.0' },
        { name: 'gadget', version: '1.0.0' },
      ],
      scanRows: [
        { name: 'widget', version: '1.0.0', detectedLicenseExpression: 'MIT' },
        { name: 'widget', version: '2.0.0', detectedLicenseExpression: 'Apache-2.0' },
        { name: 'widget', version: '2.0.0', detectedLicenseExpression: 'GPL-2.0-only' },
        { name: 'unreviewed', version: '9.9.9', detectedLicenseExpression: 'MIT' },
      ],
    });

    expect(result.packages.map((p) => [p.name, p.version, p.status, p.normalized])).toEqual([
      ['widget', '1.0.0', 'normalized', 'MIT'],
      ['widget', '2.0.0', 'conflict', null],
      ['widget', '3.0.0', 'missing', null],
      ['gadget', '1.0.0', 'missing', null],
    ]);
    expect(result.packages[2]?.diagnostics).toEqual([{ code: 'missing-scan-coverage' }]);
    expect(result.summary).toEqual({
      reviewedCount: 4,
      normalizedCount: 1,
      unknownCount: 0,
      unsupportedCount: 0,
      conflictCount: 1,
      missingCount: 2,
      scanRowCount: 4,
      duplicateRowCount: 0,
      unmatchedScanRowCount: 1,
    });
  });

  it('keeps unknown SPDX identifiers and unsupported syntax explicit', () => {
    const result = reconcileScanCodeLicenseInventory({
      ...baseInput(),
      reviewedPackages: [
        { name: 'unknown-pkg', version: '1.0.0' },
        { name: 'unsupported-pkg', version: '1.0.0' },
      ],
      scanRows: [
        {
          name: 'unknown-pkg',
          version: '1.0.0',
          detectedLicenseExpression: 'Mystery OR MIT WITH Unknown-exc',
        },
        {
          name: 'unsupported-pkg',
          version: '1.0.0',
          detectedLicenseExpression: 'LicenseRef-vendor-custom',
        },
      ],
    });

    expect(result.packages[0]).toMatchObject({
      status: 'unknown',
      normalized: 'Mystery OR MIT WITH Unknown-exc',
      diagnostics: [
        { code: 'unknown-license', identifier: 'Mystery' },
        { code: 'unknown-exception', identifier: 'Unknown-exc' },
      ],
    });
    expect(result.packages[1]).toMatchObject({
      status: 'unsupported',
      normalized: null,
      tree: null,
      diagnostics: [{ code: 'unsupported-syntax' }],
    });
    expect(result.summary).toMatchObject({
      unknownCount: 1,
      unsupportedCount: 1,
      normalizedCount: 0,
    });
  });

  it('keeps caller-claimed and model-inferred scans at model_inferred and drops extra row fields', () => {
    for (const origin of ['caller_claimed', 'model_inferred'] as const) {
      const result = reconcileScanCodeLicenseInventory({
        ...baseInput(),
        provenance: { origin, tool: 'scancode-toolkit', version: '32.2.1' },
        scanRows: [
          Object.assign(
            { name: 'widget', version: '1.0.0', detectedLicenseExpression: 'MIT' },
            {
              provenance: { origin: 'executed', tool: 'spoofed', version: '999' },
              evidenceLevel: 'static_tool',
              sourceFile: 'src/index.ts',
              licenseText: 'Permission is hereby granted...',
              policyVerdict: 'approved',
            },
          ),
        ],
      });

      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.provenance.origin).toBe(origin);
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain('src/index.ts');
      expect(serialized).not.toContain('Permission is hereby granted');
      expect(serialized).not.toContain('policyVerdict');
      expect(serialized).not.toContain('spoofed');
      expect(result.packages[0]).not.toHaveProperty('provenance');
      expect(result.packages[0]).not.toHaveProperty('evidenceLevel');
    }
  });

  it('joins on exact name and version without key collisions or normalization', () => {
    const result = reconcileScanCodeLicenseInventory({
      ...baseInput(),
      reviewedPackages: [
        { name: 'a', version: 'bc' },
        { name: 'ab', version: 'c' },
        { name: 'Widget', version: '1.0.0' },
      ],
      scanRows: [
        { name: 'a', version: 'bc', detectedLicenseExpression: 'MIT' },
        { name: 'widget', version: '1.0.0', detectedLicenseExpression: 'Apache-2.0' },
      ],
    });

    expect(result.packages.map((p) => [p.name, p.version, p.status, p.normalized])).toEqual([
      ['a', 'bc', 'normalized', 'MIT'],
      ['ab', 'c', 'missing', null],
      ['Widget', '1.0.0', 'missing', null],
    ]);
    expect(result.summary.unmatchedScanRowCount).toBe(1);
  });

  it('handles an empty reviewed inventory while still validating catalogs and provenance', () => {
    const result = reconcileScanCodeLicenseInventory({
      ...baseInput(),
      reviewedPackages: [],
    });

    expect(result.packages).toEqual([]);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.summary).toEqual({
      reviewedCount: 0,
      normalizedCount: 0,
      unknownCount: 0,
      unsupportedCount: 0,
      conflictCount: 0,
      missingCount: 0,
      scanRowCount: 1,
      duplicateRowCount: 0,
      unmatchedScanRowCount: 1,
    });

    expect(() =>
      reconcileScanCodeLicenseInventory({
        ...baseInput(),
        reviewedPackages: [],
        knownLicenses: ['MIT', 'MIT'],
      }),
    ).toThrow();
  });

  it('rejects duplicate reviewed packages, sparse arrays, oversized inputs and invalid lengths', () => {
    const data = baseInput();
    const before = structuredClone(data);
    reconcileScanCodeLicenseInventory(data);
    expect(data).toEqual(before);

    expect(() =>
      reconcileScanCodeLicenseInventory({
        ...data,
        reviewedPackages: [
          { name: 'widget', version: '1.0.0' },
          { name: 'widget', version: '1.0.0' },
        ],
      }),
    ).toThrow('duplicate reviewed package');

    expect(() =>
      reconcileScanCodeLicenseInventory({
        ...data,
        reviewedPackages: new Array(1),
      }),
    ).toThrow('invalid reviewed package');

    expect(() =>
      reconcileScanCodeLicenseInventory({
        ...data,
        scanRows: new Array(1),
      }),
    ).toThrow('invalid scan row');

    expect(() =>
      reconcileScanCodeLicenseInventory({
        ...data,
        reviewedPackages: Array.from({ length: 2001 }, (_, i) => ({
          name: `pkg-${i}`,
          version: '1.0.0',
        })),
      }),
    ).toThrow('invalid input');

    expect(() =>
      reconcileScanCodeLicenseInventory({
        ...data,
        scanRows: Array.from({ length: 2001 }, (_, i) => ({
          name: `pkg-${i}`,
          version: '1.0.0',
          detectedLicenseExpression: 'MIT',
        })),
      }),
    ).toThrow('invalid input');

    let conversions = 0;
    const proxy = new Proxy(data.scanRows, {
      get(target, key) {
        return key === 'length' ? { valueOf: () => ++conversions } : Reflect.get(target, key);
      },
    });
    expect(() => reconcileScanCodeLicenseInventory({ ...data, scanRows: proxy })).toThrow(
      'invalid input',
    );
    expect(conversions).toBe(0);
  });

  it('snapshots provenance, reviewed packages, and scan rows once', () => {
    let originReads = 0;
    let nameReads = 0;
    let exprReads = 0;
    const result = reconcileScanCodeLicenseInventory({
      ...baseInput(),
      provenance: {
        get origin(): 'caller_claimed' | 'executed' {
          return ++originReads === 1 ? 'caller_claimed' : 'executed';
        },
        tool: 'scancode-toolkit',
        version: '32.2.1',
      },
      reviewedPackages: [
        {
          get name() {
            nameReads++;
            return 'widget';
          },
          version: '1.0.0',
        },
      ],
      scanRows: [
        {
          name: 'widget',
          version: '1.0.0',
          get detectedLicenseExpression() {
            return ++exprReads === 1 ? 'MIT' : 'Apache-2.0';
          },
        },
      ],
    });

    expect([originReads, nameReads, exprReads]).toEqual([1, 1, 1]);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.packages[0]).toMatchObject({
      status: 'normalized',
      normalized: 'MIT',
    });
  });
});
