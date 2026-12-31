import { describe, expect, it } from 'vitest';
import { evaluateReuseFileCoverage } from '../src/reuse-file-coverage.js';
import {
  ReuseComponentCoverageError,
  REUSE_COMPONENT_COVERAGE_VERSION,
  evaluateReuseComponentCoverage,
} from '../src/reuse-component-coverage.js';

function coverage(
  inventory: string[],
  observations: { path: string; hasLicense: boolean; hasCopyright: boolean }[],
  complete = true,
) {
  return evaluateReuseFileCoverage({
    inventory,
    observations,
    complete,
    provenance: { origin: 'executed', tool: 'reuse', version: '4.0.3' },
  });
}

describe('evaluateReuseComponentCoverage', () => {
  it('joins overlapping component assignments and deduplicates repository totals', () => {
    const result = evaluateReuseComponentCoverage({
      coverage: coverage(
        ['shared.ts', 'only-a.ts', 'only-b.ts'],
        [
          { path: 'shared.ts', hasLicense: false, hasCopyright: true },
          { path: 'only-a.ts', hasLicense: true, hasCopyright: true },
          { path: 'only-b.ts', hasLicense: true, hasCopyright: false },
        ],
      ),
      components: [
        { component: 'b', files: ['shared.ts', 'only-b.ts'] },
        { component: 'a', files: ['shared.ts', 'only-a.ts'] },
      ],
    });

    expect(result.validatorVersion).toBe(REUSE_COMPONENT_COVERAGE_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.summary).toEqual({
      componentCount: 2,
      componentAssignments: 4,
      uniqueMappedFiles: 3,
      sharedFiles: 1,
      unmappedReuseFiles: 0,
      outsideReuseInventoryFiles: 0,
      coveredFiles: 1,
      missingLicenseFiles: 1,
      missingCopyrightFiles: 1,
      missingBothFiles: 0,
      unobservedIncompleteFiles: 0,
    });
    expect(result.files.map(({ component, path }) => `${component}:${path}`)).toEqual([
      'a:only-a.ts',
      'a:shared.ts',
      'b:only-b.ts',
      'b:shared.ts',
    ]);
    expect(result.files[1]).toMatchObject({ status: 'missing_license', missing: ['license'] });
  });

  it('reports REUSE inventory files missing from the component mapping', () => {
    const result = evaluateReuseComponentCoverage({
      coverage: coverage(
        ['mapped.ts', 'missing-map.ts'],
        [
          { path: 'mapped.ts', hasLicense: true, hasCopyright: true },
          { path: 'missing-map.ts', hasLicense: true, hasCopyright: true },
        ],
      ),
      components: [{ component: 'core', files: ['mapped.ts'] }],
    });
    expect(result.summary.unmappedReuseFiles).toBe(1);
    expect(result.diagnostics).toEqual([{ code: 'reuse-file-unmapped', path: 'missing-map.ts' }]);
  });

  it('reports component paths missing from the REUSE inventory', () => {
    const result = evaluateReuseComponentCoverage({
      coverage: coverage(
        ['known.ts'],
        [{ path: 'known.ts', hasLicense: true, hasCopyright: true }],
      ),
      components: [{ component: 'core', files: ['known.ts', 'not-scanned.ts'] }],
    });
    expect(result.summary.outsideReuseInventoryFiles).toBe(1);
    expect(result.files[1]).toMatchObject({
      status: 'outside_reuse_inventory',
      inReuseInventory: false,
    });
    expect(result.diagnostics).toContainEqual({
      code: 'component-file-outside-reuse-inventory',
      component: 'core',
      path: 'not-scanned.ts',
    });
  });

  it('preserves incomplete scan uncertainty at the component level', () => {
    const result = evaluateReuseComponentCoverage({
      coverage: coverage(
        ['observed.ts', 'not-observed.ts'],
        [{ path: 'observed.ts', hasLicense: false, hasCopyright: false }],
        false,
      ),
      components: [{ component: 'core', files: ['observed.ts', 'not-observed.ts'] }],
    });
    expect(result.complete).toBe(false);
    expect(result.summary.missingLicenseFiles).toBe(0);
    expect(result.summary.missingCopyrightFiles).toBe(0);
    expect(result.summary.missingBothFiles).toBe(1);
    expect(result.summary.unobservedIncompleteFiles).toBe(1);
    expect(result.files.find((file) => file.path === 'not-observed.ts')).toMatchObject({
      status: 'unobserved_incomplete',
      missing: [],
    });
  });

  it('rejects contradictory duplicate component and file assignments', () => {
    const source = coverage(['a.ts'], [{ path: 'a.ts', hasLicense: true, hasCopyright: true }]);
    expect(() =>
      evaluateReuseComponentCoverage({
        coverage: source,
        components: [
          { component: 'core', files: ['a.ts'] },
          { component: 'core', files: [] },
        ],
      }),
    ).toThrowError(ReuseComponentCoverageError);
    expect(() =>
      evaluateReuseComponentCoverage({
        coverage: source,
        components: [{ component: 'core', files: ['a.ts', 'a.ts'] }],
      }),
    ).toThrowError(ReuseComponentCoverageError);
  });

  it('caps diagnostic display while retaining exact totals', () => {
    const paths = Array.from(
      { length: 125 },
      (_, index) => `f${String(index).padStart(3, '0')}.ts`,
    );
    const result = evaluateReuseComponentCoverage({
      coverage: coverage(
        paths,
        paths.map((path) => ({ path, hasLicense: true, hasCopyright: true })),
      ),
      components: [{ component: 'core', files: [] }],
    });
    expect(result.totalDiagnostics).toBe(125);
    expect(result.diagnostics).toHaveLength(125);
    expect(result.diagnosticsTruncated).toBe(false);
    const overflowing = evaluateReuseComponentCoverage({
      coverage: coverage(paths.concat(paths.map((path) => `outside/${path}`)), []),
      components: [],
    });
    expect(overflowing.totalDiagnostics).toBe(250);
    expect(overflowing.diagnostics).toHaveLength(200);
    expect(overflowing.diagnosticsTruncated).toBe(true);
  });

  it('keeps caller claimed provenance below the static tool ceiling', () => {
    const result = evaluateReuseComponentCoverage({
      coverage: evaluateReuseFileCoverage({
        inventory: ['a.ts'],
        observations: [{ path: 'a.ts', hasLicense: true, hasCopyright: true }],
        complete: true,
        provenance: { origin: 'caller_claimed', tool: 'reuse', version: '4.0.3' },
      }),
      components: [{ component: 'core', files: ['a.ts'] }],
    });
    expect(result.evidenceLevel).toBe('model_inferred');
  });
});
