import { describe, expect, it } from 'vitest';
import {
  REUSE_DECLARATION_SCOPE_VERSION,
  evaluateReuseDeclarationScopeChange,
  type ReuseDeclarationScopeDeclaration,
  type ReuseDeclarationScopeFileMetadata,
  type ReuseDeclarationScopeInput,
  type ReuseDeclarationScopeSnapshot,
} from '../src/reuse-declaration-scope.js';
import { ReuseCoverageError, type ReuseToolProvenance } from '../src/reuse-file-coverage.js';

function makeProvenance(overrides: Partial<ReuseToolProvenance> = {}): ReuseToolProvenance {
  return {
    origin: 'executed',
    tool: 'reuse',
    version: '4.0.3',
    ...overrides,
  };
}

function makeFile(
  path: string,
  overrides: Partial<Omit<ReuseDeclarationScopeFileMetadata, 'path'>> = {},
): ReuseDeclarationScopeFileMetadata {
  return {
    path,
    observed: true,
    headerHasLicense: false,
    headerHasCopyright: false,
    ...overrides,
  };
}

function makeDeclaration(
  id: string,
  matchedPaths: readonly string[],
  overrides: Partial<Omit<ReuseDeclarationScopeDeclaration, 'id' | 'matchedPaths'>> = {},
): ReuseDeclarationScopeDeclaration {
  return {
    id,
    precedence: 10,
    suppliesLicense: true,
    suppliesCopyright: true,
    expansionComplete: true,
    matchedPaths,
    ...overrides,
  };
}

function makeSnapshot(
  overrides: Partial<ReuseDeclarationScopeSnapshot> = {},
): ReuseDeclarationScopeSnapshot {
  return {
    complete: true,
    files: [makeFile('src/a.ts')],
    declarations: [makeDeclaration('decl-root', ['src/a.ts'])],
    ...overrides,
  };
}

function makeInput(
  overrides: Partial<ReuseDeclarationScopeInput> = {},
): ReuseDeclarationScopeInput {
  return {
    before: makeSnapshot(),
    after: makeSnapshot(),
    provenance: makeProvenance(),
    ...overrides,
  };
}

describe('evaluateReuseDeclarationScopeChange', () => {
  it('reports stable effective coverage with static_tool evidence when executed', () => {
    const result = evaluateReuseDeclarationScopeChange(makeInput());

    expect(result.validatorVersion).toBe(REUSE_DECLARATION_SCOPE_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.provenance).toEqual({
      origin: 'executed',
      tool: 'reuse',
      version: '4.0.3',
    });
    expect(result.complete).toBe(true);
    expect(result.summary).toEqual({
      comparedFiles: 1,
      movedFiles: 0,
      addedFiles: 0,
      removedFiles: 0,
      stableCoveredFiles: 1,
      coveredWithFallbackFiles: 0,
      newlyCoveredFiles: 0,
      newlyUncoveredFiles: 0,
      ambiguousPrecedenceFiles: 0,
      incompleteExpansionFiles: 0,
      stillMissingFiles: 0,
      beforeComplete: true,
      afterComplete: true,
    });
    expect(result.files).toEqual([
      {
        path: 'src/a.ts',
        beforePath: 'src/a.ts',
        moved: false,
        status: 'stable_covered',
        license: {
          before: {
            kind: 'covered',
            provider: 'declaration',
            coveringDeclarationIds: ['decl-root'],
            topDeclarationIds: ['decl-root'],
            conflictingDeclarationIds: [],
          },
          after: {
            kind: 'covered',
            provider: 'declaration',
            coveringDeclarationIds: ['decl-root'],
            topDeclarationIds: ['decl-root'],
            conflictingDeclarationIds: [],
          },
          change: 'stable_covered',
          lostDeclarationIds: [],
          gainedDeclarationIds: [],
        },
        copyright: {
          before: {
            kind: 'covered',
            provider: 'declaration',
            coveringDeclarationIds: ['decl-root'],
            topDeclarationIds: ['decl-root'],
            conflictingDeclarationIds: [],
          },
          after: {
            kind: 'covered',
            provider: 'declaration',
            coveringDeclarationIds: ['decl-root'],
            topDeclarationIds: ['decl-root'],
            conflictingDeclarationIds: [],
          },
          change: 'stable_covered',
          lostDeclarationIds: [],
          gainedDeclarationIds: [],
        },
      },
    ]);
    expect(result.diagnostics).toEqual([]);
    expect(result.totalDiagnostics).toBe(0);
    expect(result.diagnosticsTruncated).toBe(false);
  });

  it('detects newly uncovered files and traces which declaration stopped supplying metadata', () => {
    const result = evaluateReuseDeclarationScopeChange(
      makeInput({
        before: makeSnapshot({
          files: [makeFile('src/a.ts'), makeFile('src/b.ts')],
          declarations: [
            makeDeclaration('decl-shared', ['src/a.ts', 'src/b.ts'], {
              suppliesLicense: true,
              suppliesCopyright: true,
            }),
          ],
        }),
        after: makeSnapshot({
          files: [makeFile('src/a.ts'), makeFile('src/b.ts')],
          declarations: [
            makeDeclaration('decl-shared', ['src/a.ts'], {
              suppliesLicense: true,
              suppliesCopyright: true,
            }),
          ],
        }),
      }),
    );

    expect(result.summary.stableCoveredFiles).toBe(1);
    expect(result.summary.newlyUncoveredFiles).toBe(1);
    const bEntry = result.files.find((entry) => entry.path === 'src/b.ts');
    expect(bEntry?.status).toBe('newly_uncovered');
    expect(bEntry?.license.change).toBe('newly_uncovered');
    expect(bEntry?.license.lostDeclarationIds).toEqual(['decl-shared']);
    expect(bEntry?.copyright.change).toBe('newly_uncovered');
    expect(bEntry?.copyright.lostDeclarationIds).toEqual(['decl-shared']);
    expect(result.diagnostics).toEqual([
      {
        code: 'newly-uncovered-copyright',
        path: 'src/b.ts',
        category: 'copyright',
        lostDeclarationIds: ['decl-shared'],
      },
      {
        code: 'newly-uncovered-license',
        path: 'src/b.ts',
        category: 'license',
        lostDeclarationIds: ['decl-shared'],
      },
    ]);
  });

  it('reports header fallback when a declaration stops matching but an independent file header remains', () => {
    const result = evaluateReuseDeclarationScopeChange(
      makeInput({
        before: makeSnapshot({
          files: [makeFile('src/a.ts')],
          declarations: [makeDeclaration('decl-old', ['src/a.ts'])],
        }),
        after: makeSnapshot({
          files: [
            makeFile('src/a.ts', {
              headerHasLicense: true,
              headerHasCopyright: true,
            }),
          ],
          declarations: [],
        }),
      }),
    );

    expect(result.summary.coveredWithFallbackFiles).toBe(1);
    expect(result.summary.newlyUncoveredFiles).toBe(0);
    expect(result.files[0]?.status).toBe('covered_with_fallback');
    expect(result.files[0]?.license.lostDeclarationIds).toEqual(['decl-old']);
    expect(result.files[0]?.license.after.provider).toBe('header');
    expect(result.diagnostics).toEqual([
      {
        code: 'declaration-lost-with-fallback',
        path: 'src/a.ts',
        category: 'copyright',
        lostDeclarationIds: ['decl-old'],
        fallbackProvider: 'header',
      },
      {
        code: 'declaration-lost-with-fallback',
        path: 'src/a.ts',
        category: 'license',
        lostDeclarationIds: ['decl-old'],
        fallbackProvider: 'header',
      },
    ]);
  });

  it('tracks changed declaration scope with stable effective coverage via another overlapping declaration', () => {
    const result = evaluateReuseDeclarationScopeChange(
      makeInput({
        before: makeSnapshot({
          files: [makeFile('src/lib.ts')],
          declarations: [
            makeDeclaration('decl-narrow', ['src/lib.ts'], { precedence: 20 }),
            makeDeclaration('decl-broad', ['src/lib.ts'], { precedence: 10 }),
          ],
        }),
        after: makeSnapshot({
          files: [makeFile('src/lib.ts')],
          declarations: [makeDeclaration('decl-broad', ['src/lib.ts'], { precedence: 10 })],
        }),
      }),
    );

    expect(result.summary.coveredWithFallbackFiles).toBe(1);
    expect(result.summary.newlyUncoveredFiles).toBe(0);
    const entry = result.files[0];
    expect(entry?.license.lostDeclarationIds).toEqual(['decl-narrow']);
    expect(entry?.license.gainedDeclarationIds).toEqual(['decl-broad']);
    expect(entry?.license.after.coveringDeclarationIds).toEqual(['decl-broad']);
    expect(result.diagnostics).toEqual([
      {
        code: 'declaration-lost-with-fallback',
        path: 'src/lib.ts',
        category: 'copyright',
        lostDeclarationIds: ['decl-narrow'],
        fallbackProvider: 'declaration',
        fallbackDeclarationIds: ['decl-broad'],
      },
      {
        code: 'declaration-lost-with-fallback',
        path: 'src/lib.ts',
        category: 'license',
        lostDeclarationIds: ['decl-narrow'],
        fallbackProvider: 'declaration',
        fallbackDeclarationIds: ['decl-broad'],
      },
    ]);
  });

  it('handles overlapping declarations where higher precedence overrides lower precedence', () => {
    const result = evaluateReuseDeclarationScopeChange(
      makeInput({
        before: makeSnapshot({
          files: [makeFile('src/a.ts')],
          declarations: [makeDeclaration('decl-base', ['src/a.ts'], { precedence: 10 })],
        }),
        after: makeSnapshot({
          files: [makeFile('src/a.ts')],
          declarations: [
            makeDeclaration('decl-base', ['src/a.ts'], { precedence: 10 }),
            makeDeclaration('decl-override', ['src/a.ts'], {
              precedence: 20,
              suppliesLicense: false,
              suppliesCopyright: true,
            }),
          ],
        }),
      }),
    );

    expect(result.summary.newlyUncoveredFiles).toBe(1);
    const entry = result.files[0];
    expect(entry?.license.change).toBe('newly_uncovered');
    expect(entry?.license.lostDeclarationIds).toEqual(['decl-base']);
    expect(entry?.license.after.kind).toBe('missing');
    expect(entry?.copyright.change).toBe('covered_with_fallback');
    expect(entry?.copyright.after.coveringDeclarationIds).toEqual(['decl-override']);
  });

  it('distinguishes conflicting top precedence as ambiguous instead of absent', () => {
    const result = evaluateReuseDeclarationScopeChange(
      makeInput({
        before: makeSnapshot({
          files: [makeFile('src/a.ts')],
          declarations: [makeDeclaration('decl-a', ['src/a.ts'], { precedence: 10 })],
        }),
        after: makeSnapshot({
          files: [makeFile('src/a.ts')],
          declarations: [
            makeDeclaration('decl-a', ['src/a.ts'], {
              precedence: 10,
              suppliesLicense: true,
              suppliesCopyright: true,
            }),
            makeDeclaration('decl-b', ['src/a.ts'], {
              precedence: 10,
              suppliesLicense: false,
              suppliesCopyright: true,
            }),
          ],
        }),
      }),
    );

    expect(result.summary.ambiguousPrecedenceFiles).toBe(1);
    expect(result.summary.newlyUncoveredFiles).toBe(0);
    const entry = result.files[0];
    expect(entry?.status).toBe('ambiguous_precedence');
    expect(entry?.license.after.kind).toBe('ambiguous');
    expect(entry?.license.after.conflictingDeclarationIds).toEqual(['decl-a', 'decl-b']);
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-precedence',
        path: 'src/a.ts',
        category: 'license',
        conflictingDeclarationIds: ['decl-a', 'decl-b'],
      },
    ]);
  });

  it('tracks moved files across scope boundaries and reports newly uncovered moves', () => {
    const result = evaluateReuseDeclarationScopeChange(
      makeInput({
        before: makeSnapshot({
          files: [makeFile('src/in-scope/mod.ts'), makeFile('src/in-scope/kept.ts')],
          declarations: [
            makeDeclaration('decl-in', ['src/in-scope/mod.ts', 'src/in-scope/kept.ts']),
          ],
        }),
        after: makeSnapshot({
          files: [
            makeFile('src/out-of-scope/mod.ts'),
            makeFile('src/out-of-scope/kept.ts', {
              headerHasLicense: true,
              headerHasCopyright: true,
            }),
          ],
          declarations: [makeDeclaration('decl-in', [])],
        }),
        movedFiles: [
          { from: 'src/in-scope/mod.ts', to: 'src/out-of-scope/mod.ts' },
          { from: 'src/in-scope/kept.ts', to: 'src/out-of-scope/kept.ts' },
        ],
      }),
    );

    expect(result.summary.comparedFiles).toBe(2);
    expect(result.summary.movedFiles).toBe(2);
    expect(result.summary.newlyUncoveredFiles).toBe(1);
    expect(result.summary.coveredWithFallbackFiles).toBe(1);

    const modEntry = result.files.find((entry) => entry.path === 'src/out-of-scope/mod.ts');
    expect(modEntry?.moved).toBe(true);
    expect(modEntry?.beforePath).toBe('src/in-scope/mod.ts');
    expect(modEntry?.status).toBe('newly_uncovered');

    const keptEntry = result.files.find((entry) => entry.path === 'src/out-of-scope/kept.ts');
    expect(keptEntry?.moved).toBe(true);
    expect(keptEntry?.status).toBe('covered_with_fallback');

    expect(result.diagnostics).toContainEqual({
      code: 'moved-file-uncovered',
      path: 'src/out-of-scope/mod.ts',
      beforePath: 'src/in-scope/mod.ts',
      category: 'license',
      lostDeclarationIds: ['decl-in'],
    });
  });

  it('counts a replacement at a moved source path as an addition', () => {
    const result = evaluateReuseDeclarationScopeChange(
      makeInput({
        before: makeSnapshot({
          files: [makeFile('src/a.ts')],
          declarations: [makeDeclaration('decl-a', ['src/a.ts'])],
        }),
        after: makeSnapshot({
          files: [makeFile('src/a.ts'), makeFile('src/b.ts')],
          declarations: [],
        }),
        movedFiles: [{ from: 'src/a.ts', to: 'src/b.ts' }],
      }),
    );

    expect(result.summary.comparedFiles).toBe(1);
    expect(result.summary.movedFiles).toBe(1);
    expect(result.summary.addedFiles).toBe(1);
    expect(result.summary.newlyUncoveredFiles).toBe(1);

    const replacement = result.files.find((entry) => entry.path === 'src/a.ts');
    expect(replacement?.status).toBe('added_in_after');
    expect(replacement?.beforePath).toBeNull();

    const moved = result.files.find((entry) => entry.path === 'src/b.ts');
    expect(moved?.status).toBe('newly_uncovered');
    expect(moved?.beforePath).toBe('src/a.ts');
  });

  it('distinguishes incomplete declaration expansion from confirmed absent metadata', () => {
    const result = evaluateReuseDeclarationScopeChange(
      makeInput({
        before: makeSnapshot({
          files: [makeFile('src/a.ts')],
          declarations: [makeDeclaration('decl-a', ['src/a.ts'])],
        }),
        after: makeSnapshot({
          files: [makeFile('src/a.ts')],
          declarations: [
            makeDeclaration('decl-a', [], {
              expansionComplete: false,
              suppliesLicense: true,
              suppliesCopyright: true,
            }),
          ],
        }),
      }),
    );

    expect(result.complete).toBe(false);
    expect(result.summary.incompleteExpansionFiles).toBe(1);
    expect(result.summary.newlyUncoveredFiles).toBe(0);
    expect(result.files[0]?.status).toBe('incomplete_expansion');
    expect(result.files[0]?.license.after.kind).toBe('incomplete');
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-expansion',
        path: 'src/a.ts',
        category: 'copyright',
      },
      {
        code: 'incomplete-expansion',
        path: 'src/a.ts',
        category: 'license',
      },
    ]);
  });

  it('handles partial scans without treating unobserved or omitted files as newly uncovered', () => {
    const result = evaluateReuseDeclarationScopeChange(
      makeInput({
        before: makeSnapshot({
          complete: true,
          files: [makeFile('src/kept.ts'), makeFile('src/omitted.ts')],
          declarations: [makeDeclaration('decl-root', ['src/kept.ts', 'src/omitted.ts'])],
        }),
        after: makeSnapshot({
          complete: false,
          files: [makeFile('src/kept.ts', { observed: false })],
          declarations: [],
        }),
      }),
    );

    expect(result.complete).toBe(false);
    expect(result.summary.newlyUncoveredFiles).toBe(0);
    expect(result.summary.incompleteExpansionFiles).toBe(1);
    expect(result.summary.removedFiles).toBe(1);
    expect(result.summary.beforeComplete).toBe(true);
    expect(result.summary.afterComplete).toBe(false);

    const omittedEntry = result.files.find((entry) => entry.path === 'src/omitted.ts');
    expect(omittedEntry?.status).toBe('removed_from_after');
    expect(result.diagnostics).toContainEqual({
      code: 'unobserved-in-partial-after',
      path: 'src/omitted.ts',
    });
    expect(result.diagnostics).toContainEqual({
      code: 'partial-scan',
      path: 'src/kept.ts',
      category: 'license',
    });
  });

  it('keeps an unobserved file incomplete when a matching declaration omits coverage', () => {
    const result = evaluateReuseDeclarationScopeChange(
      makeInput({
        before: makeSnapshot({
          complete: true,
          files: [makeFile('src/a.ts')],
          declarations: [makeDeclaration('decl-a', ['src/a.ts'])],
        }),
        after: makeSnapshot({
          complete: false,
          files: [makeFile('src/a.ts', { observed: false })],
          declarations: [
            makeDeclaration('decl-a', ['src/a.ts'], {
              suppliesLicense: false,
              suppliesCopyright: false,
            }),
          ],
        }),
      }),
    );

    expect(result.summary.newlyUncoveredFiles).toBe(0);
    expect(result.summary.incompleteExpansionFiles).toBe(1);
    expect(result.files[0]?.status).toBe('incomplete_expansion');
    expect(result.files[0]?.license.after.kind).toBe('incomplete');
    expect(result.diagnostics).toContainEqual({
      code: 'partial-scan',
      path: 'src/a.ts',
      category: 'license',
    });
  });

  it('produces identical output under arbitrary reordering of files, declarations, matches, and moves', () => {
    const first = evaluateReuseDeclarationScopeChange({
      before: {
        complete: true,
        files: [makeFile('src/z.ts'), makeFile('src/a.ts'), makeFile('src/old.ts')],
        declarations: [
          makeDeclaration('decl-2', ['src/z.ts', 'src/a.ts'], { precedence: 20 }),
          makeDeclaration('decl-1', ['src/old.ts', 'src/a.ts'], { precedence: 10 }),
        ],
      },
      after: {
        complete: true,
        files: [makeFile('src/new.ts'), makeFile('src/z.ts'), makeFile('src/a.ts')],
        declarations: [
          makeDeclaration('decl-1', ['src/a.ts'], { precedence: 10 }),
          makeDeclaration('decl-2', ['src/z.ts'], { precedence: 20 }),
        ],
      },
      movedFiles: [{ from: 'src/old.ts', to: 'src/new.ts' }],
      provenance: makeProvenance(),
    });

    const second = evaluateReuseDeclarationScopeChange({
      before: {
        complete: true,
        files: [makeFile('src/old.ts'), makeFile('src/a.ts'), makeFile('src/z.ts')],
        declarations: [
          makeDeclaration('decl-1', ['src/a.ts', 'src/old.ts'], { precedence: 10 }),
          makeDeclaration('decl-2', ['src/a.ts', 'src/z.ts'], { precedence: 20 }),
        ],
      },
      after: {
        complete: true,
        files: [makeFile('src/a.ts'), makeFile('src/z.ts'), makeFile('src/new.ts')],
        declarations: [
          makeDeclaration('decl-2', ['src/z.ts'], { precedence: 20 }),
          makeDeclaration('decl-1', ['src/a.ts'], { precedence: 10 }),
        ],
      },
      movedFiles: [{ from: 'src/old.ts', to: 'src/new.ts' }],
      provenance: makeProvenance(),
    });

    expect(second).toEqual(first);
  });

  it('never promotes unverified provenance and does not copy author or license text', () => {
    const secretAuthor = 'Alice Example <alice@example.invalid>';
    const secretLicense = 'Full custom license text';
    const result = evaluateReuseDeclarationScopeChange(
      makeInput({
        before: makeSnapshot({
          files: [
            {
              ...makeFile('src/a.ts'),
              author: secretAuthor,
              licenseText: secretLicense,
            } as ReuseDeclarationScopeFileMetadata,
          ],
          declarations: [
            {
              ...makeDeclaration('decl-a', ['src/a.ts']),
              licenseText: secretLicense,
            } as ReuseDeclarationScopeDeclaration,
          ],
        }),
        after: makeSnapshot({
          files: [makeFile('src/a.ts')],
          declarations: [],
        }),
        provenance: makeProvenance({ origin: 'caller_claimed' }),
      }),
    );

    expect(result.evidenceLevel).toBe('model_inferred');
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secretAuthor);
    expect(serialized).not.toContain(secretLicense);
    expect(serialized).not.toContain('licenseText');
    expect(serialized).not.toContain('author');
  });

  it('rejects malformed paths, duplicate IDs, invalid moves, and sparse arrays without echoing inputs', () => {
    const badPath = '../escape/secret.ts';
    let pathError: unknown;
    try {
      evaluateReuseDeclarationScopeChange(
        makeInput({
          before: makeSnapshot({ files: [makeFile(badPath)] }),
        }),
      );
    } catch (error) {
      pathError = error;
    }
    expect(pathError).toBeInstanceOf(ReuseCoverageError);
    expect((pathError as ReuseCoverageError).code).toBe('invalid-path');
    expect((pathError as Error).message).not.toContain(badPath);

    expect(() =>
      evaluateReuseDeclarationScopeChange(
        makeInput({
          before: makeSnapshot({
            declarations: [
              makeDeclaration('dup-id', ['src/a.ts']),
              makeDeclaration('dup-id', ['src/a.ts']),
            ],
          }),
        }),
      ),
    ).toThrowError(ReuseCoverageError);

    expect(() =>
      evaluateReuseDeclarationScopeChange(
        makeInput({
          before: makeSnapshot({ files: [makeFile('src/a.ts')] }),
          after: makeSnapshot({ files: [makeFile('src/b.ts')] }),
          movedFiles: [{ from: 'src/missing.ts', to: 'src/b.ts' }],
        }),
      ),
    ).toThrowError(ReuseCoverageError);

    expect(() =>
      evaluateReuseDeclarationScopeChange(
        makeInput({
          before: makeSnapshot({ files: new Array<ReuseDeclarationScopeFileMetadata>(1) }),
        }),
      ),
    ).toThrowError(ReuseCoverageError);
  });

  it('snapshots getter-backed fields once and does not mutate caller inputs', () => {
    const input = makeInput();
    const beforeClone = structuredClone(input);
    evaluateReuseDeclarationScopeChange(input);
    expect(input).toEqual(beforeClone);

    let originReads = 0;
    let precedenceReads = 0;
    const provenance: ReuseToolProvenance = {
      get origin(): 'caller_claimed' | 'executed' {
        return ++originReads === 1 ? 'caller_claimed' : 'executed';
      },
      tool: 'reuse',
      version: '4.0.3',
    };
    const decl: ReuseDeclarationScopeDeclaration = {
      id: 'decl-a',
      get precedence() {
        return ++precedenceReads === 1 ? 10 : 99;
      },
      suppliesLicense: true,
      suppliesCopyright: true,
      expansionComplete: true,
      matchedPaths: ['src/a.ts'],
    };
    const result = evaluateReuseDeclarationScopeChange({
      before: makeSnapshot({ declarations: [decl] }),
      after: makeSnapshot(),
      provenance,
    });

    expect(originReads).toBe(1);
    expect(precedenceReads).toBe(1);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('bounds diagnostics while preserving exact summary counts and emits no compliance verdicts', () => {
    const paths = Array.from({ length: 120 }, (_, i) => `src/f-${String(i).padStart(3, '0')}.ts`);
    const result = evaluateReuseDeclarationScopeChange(
      makeInput({
        before: makeSnapshot({
          files: paths.map((p) => makeFile(p)),
          declarations: [makeDeclaration('decl-all', paths)],
        }),
        after: makeSnapshot({
          files: paths.map((p) => makeFile(p)),
          declarations: [],
        }),
      }),
    );

    expect(result.summary.newlyUncoveredFiles).toBe(120);
    expect(result.totalDiagnostics).toBe(240);
    expect(result.diagnostics).toHaveLength(200);
    expect(result.diagnosticsTruncated).toBe(true);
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
