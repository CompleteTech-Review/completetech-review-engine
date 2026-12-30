import { describe, expect, it } from 'vitest';
import { reconcileScanCodeLicenseInventory } from '../src/scancode-license-inventory.js';
import {
  assessLicenseExceptionCoverage,
  type LicenseExceptionCoverageInput,
} from '../src/license-exception-coverage.js';

const scan = () =>
  reconcileScanCodeLicenseInventory({
    reviewedPackages: [
      { name: 'widget', version: '1' },
      { name: 'widget', version: '2' },
      { name: 'unknown-widget', version: '1' },
      { name: 'conflict-widget', version: '1' },
      { name: 'unsupported-widget', version: '1' },
    ],
    scanRows: [
      {
        name: 'widget',
        version: '1',
        detectedLicenseExpression:
          '(MIT WITH Classpath-exception-2.0 AND Apache-2.0) OR (GPL-2.0-only WITH Classpath-exception-2.0)',
      },
      {
        name: 'widget',
        version: '2',
        detectedLicenseExpression: 'Apache-2.0 WITH Missing-text-exception',
      },
      {
        name: 'unknown-widget',
        version: '1',
        detectedLicenseExpression: 'Unlisted WITH Mystery-exception',
      },
      { name: 'conflict-widget', version: '1', detectedLicenseExpression: 'MIT' },
      { name: 'conflict-widget', version: '1', detectedLicenseExpression: 'Apache-2.0' },
      { name: 'unsupported-widget', version: '1', detectedLicenseExpression: 'MIT+' },
    ],
    knownLicenses: ['MIT', 'Apache-2.0', 'GPL-2.0-only'],
    knownExceptions: ['Classpath-exception-2.0', 'Missing-text-exception'],
    provenance: { origin: 'caller_claimed', tool: 'fixture', version: '1' },
  });

const input = (complete: boolean): LicenseExceptionCoverageInput => ({
  scan: scan(),
  reviewedExceptionTexts: [
    { identifier: 'Classpath-exception-2.0', text: 'Reviewed text' },
    { identifier: 'Unrelated-exception', text: 'Unrelated text' },
  ],
  inventoryCompleteness: complete ? 'complete' : 'incomplete',
});

describe('license exception text coverage', () => {
  it('walks nested WITH nodes and deduplicates per exact package version', () => {
    const result = assessLicenseExceptionCoverage(input(false));
    expect(result.packages[0]?.exceptions).toEqual([
      { identifier: 'Classpath-exception-2.0', textStatus: 'present' },
    ]);
    expect(result.packages[1]?.exceptions).toEqual([
      { identifier: 'Missing-text-exception', textStatus: 'inventory-incomplete' },
    ]);
    expect(result.packages.slice(0, 2).map(({ name, version }) => [name, version])).toEqual([
      ['widget', '1'],
      ['widget', '2'],
    ]);
  });

  it('distinguishes confirmed missing text from incomplete inventory', () => {
    expect(assessLicenseExceptionCoverage(input(true)).packages[1]?.exceptions).toEqual([
      { identifier: 'Missing-text-exception', textStatus: 'missing' },
    ]);
  });

  it('retains unknown, conflicting, unsupported, and missing scan outcomes', () => {
    const result = assessLicenseExceptionCoverage(input(true));
    expect(result.packages.map(({ scanStatus }) => scanStatus)).toEqual([
      'normalized',
      'normalized',
      'unknown',
      'conflict',
      'unsupported',
    ]);
    expect(result.packages[2]?.exceptions).toEqual([
      { identifier: 'Mystery-exception', textStatus: 'unknown' },
    ]);
    expect(result.provenance).toEqual(scan().provenance);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('is independent of reviewed text inventory order and ignores unrelated texts', () => {
    const original = input(true);
    const reordered = {
      ...original,
      reviewedExceptionTexts: [...original.reviewedExceptionTexts].reverse(),
    };
    expect(assessLicenseExceptionCoverage(reordered)).toEqual(
      assessLicenseExceptionCoverage(original),
    );
  });

  it('accepts reviewed exception texts with line breaks and tabs', () => {
    const multiline = input(true);
    const withMultilineText = {
      ...multiline,
      reviewedExceptionTexts: [
        {
          identifier: 'Classpath-exception-2.0',
          text: 'As a special exception,\r\nyou may link\tthis text.',
        },
      ],
    };

    expect(assessLicenseExceptionCoverage(withMultilineText).packages[0]?.exceptions).toEqual([
      { identifier: 'Classpath-exception-2.0', textStatus: 'present' },
    ]);
  });
});
