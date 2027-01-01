import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  REUSE_FILE_COVERAGE_VERSION,
  ReuseCoverageError,
  evaluateReuseFileCoverage,
  type ReuseFileCoverageInput,
  type ReuseFileObservation,
  type ReuseToolProvenance,
} from '../src/reuse-file-coverage.js';

type MetadataLabel = { path: string; category: 'license' | 'copyright' };
type MetadataCorpusCase = {
  id: string;
  inventory: string[];
  observations: ReuseFileObservation[];
  complete: boolean;
  provenance: ReuseToolProvenance;
  expected: MetadataLabel[];
  unavailable?: boolean;
};

const metadataCorpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/reuse-metadata-corpus-v1/corpus.json', import.meta.url),
);

function metadataLabelKey(label: MetadataLabel): string {
  return JSON.stringify([label.path, label.category]);
}

function scoreMetadataLabels(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = unmatched.indexOf(observation);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

describe('reuse metadata coverage corpus v1', () => {
  it('matches independently authored path and metadata-category labels one to one', () => {
    const corpus = JSON.parse(readFileSync(metadataCorpusPath, 'utf8')) as {
      version: number;
      cases: MetadataCorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'complete-inventory-unobserved',
        'copyright-only',
        'fully-annotated',
        'incomplete-inventory-unobserved',
        'invalid-provenance',
        'license-only',
        'unannotated',
      ].sort(),
    );

    const expected: string[] = [];
    const actual: string[] = [];
    let unavailableCases = 0;
    for (const item of corpus.cases) {
      if (item.unavailable) {
        unavailableCases++;
        if (item.id === 'invalid-provenance') {
          expect(() => evaluateReuseFileCoverage(item)).toThrowError(ReuseCoverageError);
        } else {
          const result = evaluateReuseFileCoverage(item);
          expect(result.files.some(({ status }) => status === 'unobserved_incomplete')).toBe(true);
          expect(result.files.flatMap(({ missing }) => missing)).toEqual([]);
        }
        continue;
      }

      const result = evaluateReuseFileCoverage(item);
      const observedMissing = result.files.flatMap(({ path, missing }) =>
        missing.map((category) => ({ path, category })),
      );
      expect(observedMissing, item.id).toEqual(item.expected);
      expected.push(...item.expected.map(metadataLabelKey));
      actual.push(...observedMissing.map(metadataLabelKey));
    }

    const metrics = scoreMetadataLabels(expected, actual);
    console.info('Reuse metadata corpus path/category scores', { ...metrics, unavailableCases });
    expect(metrics).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailableCases).toBe(2);

    const deliberatelyWrongLabel = [...actual];
    deliberatelyWrongLabel[0] = metadataLabelKey({ path: 'src/wrong.ts', category: 'copyright' });
    expect(scoreMetadataLabels(expected, deliberatelyWrongLabel)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      misses: 1,
      precision: 5 / 6,
      recall: 5 / 6,
    });
  });
});

function makeProvenance(overrides: Partial<ReuseToolProvenance> = {}): ReuseToolProvenance {
  return {
    origin: 'executed',
    tool: 'reuse',
    version: '4.0.3',
    ...overrides,
  };
}

function makeInput(overrides: Partial<ReuseFileCoverageInput> = {}): ReuseFileCoverageInput {
  return {
    inventory: ['src/a/index.ts', 'src/b/index.ts'],
    observations: [
      { path: 'src/a/index.ts', hasLicense: true, hasCopyright: true },
      { path: 'src/b/index.ts', hasLicense: true, hasCopyright: true },
    ],
    complete: true,
    provenance: makeProvenance(),
    ...overrides,
  };
}

describe('evaluateReuseFileCoverage', () => {
  it('reports covered files with static_tool evidence when provenance is executed', () => {
    const result = evaluateReuseFileCoverage(makeInput());

    expect(result.validatorVersion).toBe(REUSE_FILE_COVERAGE_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.provenance).toEqual({
      origin: 'executed',
      tool: 'reuse',
      version: '4.0.3',
    });
    expect(result.complete).toBe(true);
    expect(result.summary).toEqual({
      inventoryFiles: 2,
      observedFiles: 2,
      coveredFiles: 2,
      missingLicenseFiles: 0,
      missingCopyrightFiles: 0,
      missingBothFiles: 0,
      unobservedIncompleteFiles: 0,
      outsideInventoryObservations: 0,
    });
    expect(result.files).toEqual([
      { path: 'src/a/index.ts', observed: true, status: 'covered', missing: [] },
      { path: 'src/b/index.ts', observed: true, status: 'covered', missing: [] },
    ]);
    expect(result.diagnostics).toEqual([]);
    expect(result.totalDiagnostics).toBe(0);
    expect(result.diagnosticsTruncated).toBe(false);
  });

  it('preserves which metadata category is missing for each observed file', () => {
    const result = evaluateReuseFileCoverage(
      makeInput({
        inventory: ['a.ts', 'b.ts', 'c.ts', 'd.ts'],
        observations: [
          { path: 'a.ts', hasLicense: true, hasCopyright: true },
          { path: 'b.ts', hasLicense: false, hasCopyright: true },
          { path: 'c.ts', hasLicense: true, hasCopyright: false },
          { path: 'd.ts', hasLicense: false, hasCopyright: false },
        ],
      }),
    );

    expect(result.summary).toEqual({
      inventoryFiles: 4,
      observedFiles: 4,
      coveredFiles: 1,
      missingLicenseFiles: 1,
      missingCopyrightFiles: 1,
      missingBothFiles: 1,
      unobservedIncompleteFiles: 0,
      outsideInventoryObservations: 0,
    });
    expect(result.files).toEqual([
      { path: 'a.ts', observed: true, status: 'covered', missing: [] },
      { path: 'b.ts', observed: true, status: 'missing_license', missing: ['license'] },
      { path: 'c.ts', observed: true, status: 'missing_copyright', missing: ['copyright'] },
      {
        path: 'd.ts',
        observed: true,
        status: 'missing_license_and_copyright',
        missing: ['license', 'copyright'],
      },
    ]);
    expect(result.diagnostics).toEqual([
      { code: 'missing-license', path: 'b.ts' },
      { code: 'missing-copyright', path: 'c.ts' },
      { code: 'missing-copyright', path: 'd.ts' },
      { code: 'missing-license', path: 'd.ts' },
    ]);
    expect(result.totalDiagnostics).toBe(4);
    expect(result.diagnosticsTruncated).toBe(false);
  });

  it('distinguishes unobserved files in incomplete reports from confirmed missing declarations', () => {
    const completeResult = evaluateReuseFileCoverage(
      makeInput({
        inventory: ['present.ts', 'absent.ts'],
        observations: [{ path: 'present.ts', hasLicense: true, hasCopyright: true }],
        complete: true,
      }),
    );
    expect(completeResult.files[0]).toEqual({
      path: 'absent.ts',
      observed: false,
      status: 'missing_license_and_copyright',
      missing: ['license', 'copyright'],
    });
    expect(completeResult.summary.missingBothFiles).toBe(1);
    expect(completeResult.summary.unobservedIncompleteFiles).toBe(0);
    expect(completeResult.diagnostics).toEqual([
      { code: 'missing-copyright', path: 'absent.ts' },
      { code: 'missing-license', path: 'absent.ts' },
    ]);

    const incompleteResult = evaluateReuseFileCoverage(
      makeInput({
        inventory: ['present.ts', 'absent.ts', 'explicit-missing.ts'],
        observations: [
          { path: 'present.ts', hasLicense: true, hasCopyright: true },
          { path: 'explicit-missing.ts', hasLicense: false, hasCopyright: true },
        ],
        complete: false,
      }),
    );
    expect(incompleteResult.complete).toBe(false);
    expect(incompleteResult.files).toEqual([
      { path: 'absent.ts', observed: false, status: 'unobserved_incomplete', missing: [] },
      {
        path: 'explicit-missing.ts',
        observed: true,
        status: 'missing_license',
        missing: ['license'],
      },
      { path: 'present.ts', observed: true, status: 'covered', missing: [] },
    ]);
    expect(incompleteResult.summary.missingLicenseFiles).toBe(1);
    expect(incompleteResult.summary.missingBothFiles).toBe(0);
    expect(incompleteResult.summary.unobservedIncompleteFiles).toBe(1);
    expect(incompleteResult.diagnostics).toEqual([
      { code: 'unobserved-incomplete', path: 'absent.ts' },
      { code: 'missing-license', path: 'explicit-missing.ts' },
    ]);
  });

  it('matches nested paths with equal basenames by exact normalized path only', () => {
    const result = evaluateReuseFileCoverage(
      makeInput({
        inventory: ['packages/a/index.ts', 'packages/b/index.ts', 'index.ts'],
        observations: [
          { path: 'packages/a/index.ts', hasLicense: true, hasCopyright: true },
          { path: 'packages/b/index.ts', hasLicense: false, hasCopyright: true },
          { path: 'index.ts', hasLicense: true, hasCopyright: false },
        ],
      }),
    );

    expect(result.files).toEqual([
      { path: 'index.ts', observed: true, status: 'missing_copyright', missing: ['copyright'] },
      { path: 'packages/a/index.ts', observed: true, status: 'covered', missing: [] },
      {
        path: 'packages/b/index.ts',
        observed: true,
        status: 'missing_license',
        missing: ['license'],
      },
    ]);
  });

  it('keeps path matching case-sensitive and reports out-of-inventory observations separately', () => {
    const result = evaluateReuseFileCoverage(
      makeInput({
        inventory: ['src/App.ts'],
        observations: [
          { path: 'src/app.ts', hasLicense: true, hasCopyright: true },
          { path: 'docs/extra.md', hasLicense: true, hasCopyright: true },
        ],
        complete: true,
      }),
    );

    expect(result.summary.outsideInventoryObservations).toBe(2);
    expect(result.summary.observedFiles).toBe(0);
    expect(result.summary.missingBothFiles).toBe(1);
    expect(result.files).toEqual([
      {
        path: 'src/App.ts',
        observed: false,
        status: 'missing_license_and_copyright',
        missing: ['license', 'copyright'],
      },
    ]);
    expect(result.diagnostics).toEqual([
      { code: 'observation-outside-inventory', path: 'docs/extra.md' },
      { code: 'missing-copyright', path: 'src/App.ts' },
      { code: 'missing-license', path: 'src/App.ts' },
      { code: 'observation-outside-inventory', path: 'src/app.ts' },
    ]);
  });

  it('rejects duplicate files in inventory and observations', () => {
    expect(() =>
      evaluateReuseFileCoverage(
        makeInput({
          inventory: ['src/a.ts', 'src/a.ts'],
          observations: [],
        }),
      ),
    ).toThrowError(ReuseCoverageError);

    expect(() =>
      evaluateReuseFileCoverage(
        makeInput({
          inventory: ['src/a.ts'],
          observations: [
            { path: 'src/a.ts', hasLicense: true, hasCopyright: true },
            { path: 'src/a.ts', hasLicense: false, hasCopyright: false },
          ],
        }),
      ),
    ).toThrowError(ReuseCoverageError);
  });

  it.each([
    '',
    ' ',
    ' src/a.ts',
    'src/a.ts ',
    '/src/a.ts',
    'src/a.ts/',
    './src/a.ts',
    'src/./a.ts',
    'src/../a.ts',
    '../a.ts',
    '.',
    '..',
    'src//a.ts',
    'src\\a.ts',
    'C:src/a.ts',
    'C:/src/a.ts',
    'src/a\0.ts',
    'src/a\n.ts',
    'src/a\x7f.ts',
    'a'.repeat(1025),
  ])('rejects malformed path %j in inventory and observations without echoing it', (badPath) => {
    let inventoryError: unknown;
    try {
      evaluateReuseFileCoverage(makeInput({ inventory: [badPath], observations: [] }));
    } catch (error) {
      inventoryError = error;
    }
    expect(inventoryError).toBeInstanceOf(ReuseCoverageError);
    expect((inventoryError as ReuseCoverageError).code).toBe('invalid-path');
    if (badPath.length >= 3) {
      expect((inventoryError as Error).message).not.toContain(badPath);
    }

    let observationError: unknown;
    try {
      evaluateReuseFileCoverage(
        makeInput({
          inventory: ['src/ok.ts'],
          observations: [{ path: badPath, hasLicense: true, hasCopyright: true }],
        }),
      );
    } catch (error) {
      observationError = error;
    }
    expect(observationError).toBeInstanceOf(ReuseCoverageError);
    expect((observationError as ReuseCoverageError).code).toBe('invalid-path');
  });

  it('produces identical output under arbitrary reordering of inventory and observations', () => {
    const first = evaluateReuseFileCoverage(
      makeInput({
        inventory: ['z/file.ts', 'a/file.ts', 'm/file.ts', 'a/B.ts'],
        observations: [
          { path: 'extra/z.ts', hasLicense: true, hasCopyright: true },
          { path: 'z/file.ts', hasLicense: false, hasCopyright: true },
          { path: 'extra/a.ts', hasLicense: false, hasCopyright: false },
          { path: 'a/file.ts', hasLicense: true, hasCopyright: false },
        ],
        complete: false,
      }),
    );

    const second = evaluateReuseFileCoverage(
      makeInput({
        inventory: ['a/B.ts', 'm/file.ts', 'z/file.ts', 'a/file.ts'],
        observations: [
          { path: 'a/file.ts', hasLicense: true, hasCopyright: false },
          { path: 'extra/a.ts', hasLicense: false, hasCopyright: false },
          { path: 'z/file.ts', hasLicense: false, hasCopyright: true },
          { path: 'extra/z.ts', hasLicense: true, hasCopyright: true },
        ],
        complete: false,
      }),
    );

    expect(second).toEqual(first);
  });

  it('never promotes unverified provenance and keeps provenance separate from file records', () => {
    for (const [origin, expectedLevel] of [
      ['executed', 'static_tool'],
      ['caller_claimed', 'model_inferred'],
      ['model_inferred', 'model_inferred'],
    ] as const) {
      const result = evaluateReuseFileCoverage(
        makeInput({
          provenance: makeProvenance({ origin }),
        }),
      );
      expect(result.evidenceLevel).toBe(expectedLevel);
      expect(result.provenance.origin).toBe(origin);
      expect(result.files[0]).not.toHaveProperty('provenance');
      expect(result.files[0]).not.toHaveProperty('evidenceLevel');
    }

    expect(() =>
      evaluateReuseFileCoverage(makeInput({ provenance: makeProvenance({ version: '' }) })),
    ).toThrowError(ReuseCoverageError);
    expect(() =>
      evaluateReuseFileCoverage(makeInput({ provenance: makeProvenance({ tool: '   ' }) })),
    ).toThrowError(ReuseCoverageError);
    expect(() =>
      evaluateReuseFileCoverage(makeInput({ provenance: makeProvenance({ tool: 'reuse\n4' }) })),
    ).toThrowError(ReuseCoverageError);
  });

  it('does not copy author names or license text passed as extra fields on observations', () => {
    const secretAuthor = 'Alice Example <alice@example.invalid>';
    const secretLicense = 'Full custom license text that must not appear in diagnostics';
    const observations = [
      {
        path: 'src/a.ts',
        hasLicense: false,
        hasCopyright: false,
        author: secretAuthor,
        copyright: `Copyright (c) 2026 ${secretAuthor}`,
        licenseText: secretLicense,
        provenance: { origin: 'executed' },
      } as ReuseFileObservation,
    ];

    const result = evaluateReuseFileCoverage(
      makeInput({
        inventory: ['src/a.ts'],
        observations,
        provenance: makeProvenance({ origin: 'model_inferred' }),
      }),
    );

    const serialized = JSON.stringify(result);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(serialized).not.toContain(secretAuthor);
    expect(serialized).not.toContain(secretLicense);
    expect(serialized).not.toContain('Copyright (c)');
    expect(serialized).not.toContain('licenseText');
    expect(serialized).not.toContain('author');
  });

  it('bounds diagnostics while preserving exact summary counts and truncation flag', () => {
    const inventory = Array.from(
      { length: 150 },
      (_, index) => `src/file-${String(index).padStart(3, '0')}.ts`,
    );
    const result = evaluateReuseFileCoverage(
      makeInput({
        inventory,
        observations: [],
        complete: true,
      }),
    );

    expect(result.summary.inventoryFiles).toBe(150);
    expect(result.summary.missingBothFiles).toBe(150);
    expect(result.totalDiagnostics).toBe(300);
    expect(result.diagnostics).toHaveLength(200);
    expect(result.diagnosticsTruncated).toBe(true);
    expect(result.files).toHaveLength(150);
  });

  it('snapshots provenance and observation fields once and does not mutate caller input', () => {
    const input = makeInput();
    const before = structuredClone(input);
    evaluateReuseFileCoverage(input);
    expect(input).toEqual(before);

    let originReads = 0;
    let pathReads = 0;
    let licenseReads = 0;
    let copyrightReads = 0;
    const provenance: ReuseToolProvenance = {
      get origin(): 'caller_claimed' | 'executed' {
        return ++originReads === 1 ? 'caller_claimed' : 'executed';
      },
      tool: 'reuse',
      version: '4.0.3',
    };
    const observation: ReuseFileObservation = {
      get path() {
        pathReads++;
        return 'src/a.ts';
      },
      get hasLicense() {
        return ++licenseReads === 1 ? false : true;
      },
      get hasCopyright() {
        return ++copyrightReads === 1 ? true : false;
      },
    };
    const result = evaluateReuseFileCoverage({
      inventory: ['src/a.ts'],
      observations: [observation],
      complete: true,
      provenance,
    });

    expect([originReads, pathReads, licenseReads, copyrightReads]).toEqual([1, 1, 1, 1]);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.files[0]).toEqual({
      path: 'src/a.ts',
      observed: true,
      status: 'missing_license',
      missing: ['license'],
    });
  });

  it('rejects sparse arrays, invalid booleans, and invalid array lengths without coercion', () => {
    expect(() =>
      evaluateReuseFileCoverage(makeInput({ inventory: new Array<string>(1) })),
    ).toThrowError(ReuseCoverageError);

    expect(() =>
      evaluateReuseFileCoverage(
        makeInput({
          inventory: ['src/a.ts'],
          observations: new Array<ReuseFileObservation>(1),
        }),
      ),
    ).toThrowError(ReuseCoverageError);

    expect(() =>
      evaluateReuseFileCoverage(makeInput({ complete: 'true' as unknown as boolean })),
    ).toThrowError(ReuseCoverageError);

    expect(() =>
      evaluateReuseFileCoverage(
        makeInput({
          inventory: ['src/a.ts'],
          observations: [
            { path: 'src/a.ts', hasLicense: 1 as unknown as boolean, hasCopyright: true },
          ],
        }),
      ),
    ).toThrowError(ReuseCoverageError);

    let conversions = 0;
    const proxy = new Proxy(['src/a.ts'], {
      get(target, key) {
        if (key === 'length') {
          return { valueOf: () => ++conversions };
        }
        return Reflect.get(target, key);
      },
    });
    expect(() => evaluateReuseFileCoverage(makeInput({ inventory: proxy }))).toThrowError(
      ReuseCoverageError,
    );
    expect(conversions).toBe(0);
  });

  it('emits no compliance verdict or release recommendation fields', () => {
    const result = evaluateReuseFileCoverage(makeInput());
    expect(Object.keys(result).sort()).toEqual([
      'complete',
      'diagnostics',
      'diagnosticsTruncated',
      'evidenceLevel',
      'files',
      'provenance',
      'summary',
      'totalDiagnostics',
      'validatorVersion',
    ]);
  });
});
