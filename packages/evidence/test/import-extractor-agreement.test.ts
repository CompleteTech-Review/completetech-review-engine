import { describe, expect, it } from 'vitest';
import {
  compareEquivalentImportExtractorCycles,
  compareImportExtractorAgreement,
} from '../src/import-extractor-agreement.js';
import type { DependencyCruiserReportInput } from '../src/dependency-cruiser-inventory.js';

const revision = 'a'.repeat(40);
const files = ['src/a.ts', 'src/b.ts', 'src/isolated.ts'];
const cruiser = (
  modules: DependencyCruiserReportInput['modules'],
): DependencyCruiserReportInput => ({
  repositoryFiles: files,
  modules,
  extractionComplete: true,
});
const madge = (adjacency: Record<string, string[]>, rev = revision, complete = true) => ({
  adjacency,
  toolVersion: 'madge@8.0.0',
  revision: rev,
  complete,
});
const compare = (
  dependencyCruiser: DependencyCruiserReportInput,
  m = madge({
    'src/a.ts': ['src/b.ts'],
    'src/b.ts': ['src/a.ts'],
    'src/isolated.ts': [],
  }),
) => compareImportExtractorAgreement({ revision, fileScope: files, dependencyCruiser, madge: m });

describe('import extractor agreement', () => {
  it('agrees across reordered equivalent graphs, duplicate imports, and external dependencies', () => {
    const result = compare(
      cruiser([
        {
          source: 'src/a.ts',
          dependencies: [
            { kind: 'external', resolved: 'pkg/index.js' },
            { kind: 'local', resolved: 'src/b.ts' },
            { kind: 'local', resolved: 'src/b.ts' },
          ],
        },
        { source: 'src/b.ts', dependencies: [{ kind: 'local', resolved: 'src/a.ts' }] },
        { source: 'src/isolated.ts', dependencies: [] },
      ]),
      madge({
        'src/isolated.ts': [],
        'src/b.ts': ['src/a.ts'],
        'src/a.ts': ['src/b.ts', 'src/b.ts'],
      }),
    );
    expect(result).toMatchObject({ available: true, missingModules: [], missingEdges: [] });
  });

  it('reports module omissions separately from directed edge omissions', () => {
    const result = compare(
      cruiser([
        { source: 'src/a.ts', dependencies: [{ kind: 'local', resolved: 'src/b.ts' }] },
        { source: 'src/b.ts', dependencies: [{ kind: 'local', resolved: 'src/a.ts' }] },
        { source: 'src/isolated.ts', dependencies: [] },
      ]),
      madge({ 'src/a.ts': ['src/b.ts'], 'src/b.ts': [] }),
    );
    expect(result.missingModules).toEqual([{ module: 'src/isolated.ts', missingFrom: 'madge' }]);
    expect(result.missingEdges).toEqual([
      { source: 'src/b.ts', target: 'src/a.ts', missingFrom: 'madge' },
    ]);
  });

  it('retains edge direction and treats a single missing cycle edge as a graph disagreement', () => {
    const result = compare(
      cruiser([
        { source: 'src/a.ts', dependencies: [{ kind: 'local', resolved: 'src/b.ts' }] },
        { source: 'src/b.ts', dependencies: [{ kind: 'local', resolved: 'src/a.ts' }] },
        { source: 'src/isolated.ts', dependencies: [] },
      ]),
      madge({ 'src/a.ts': [], 'src/b.ts': ['src/a.ts'], 'src/isolated.ts': [] }),
    );
    expect(result.missingEdges).toEqual([
      { source: 'src/a.ts', target: 'src/b.ts', missingFrom: 'madge' },
    ]);
    expect(
      compareEquivalentImportExtractorCycles(
        [
          { module: 'src/a.ts', imports: ['src/b.ts'] },
          { module: 'src/b.ts', imports: ['src/a.ts'] },
        ],
        [
          { module: 'src/a.ts', imports: [] },
          { module: 'src/b.ts', imports: ['src/a.ts'] },
        ],
      ).cycles,
    ).toEqual([]);
  });

  it('makes stale revisions unavailable', () => {
    expect(
      compare(
        cruiser([
          { source: 'src/a.ts', dependencies: [] },
          { source: 'src/b.ts', dependencies: [] },
          { source: 'src/isolated.ts', dependencies: [] },
        ]),
        madge({}, 'b'.repeat(40)),
      ).unavailableReasons,
    ).toContain('revision_mismatch');
  });

  it('makes a dependency-cruiser file scope mismatch unavailable', () => {
    const wrongScope: DependencyCruiserReportInput = {
      repositoryFiles: ['src/a.ts', 'src/b.ts'],
      modules: [
        { source: 'src/a.ts', dependencies: [] },
        { source: 'src/b.ts', dependencies: [] },
      ],
      extractionComplete: true,
    };
    expect(compare(wrongScope).unavailableReasons).toContain('file_scope_mismatch');
  });

  it('preserves incomplete extraction and unresolved local dependency as unavailable', () => {
    const partial = {
      ...cruiser([
        { source: 'src/a.ts', dependencies: [{ kind: 'local' }] },
        { source: 'src/b.ts', dependencies: [] },
        { source: 'src/isolated.ts', dependencies: [] },
      ]),
      extractionComplete: false,
    };
    expect(compare(partial).unavailableReasons).toEqual([
      'dependency_cruiser_extraction_incomplete',
      'dependency_cruiser_unresolved_local_dependency',
    ]);
    const unresolvedMadge = madge({
      'src/a.ts': ['src/missing.ts'],
      'src/b.ts': [],
      'src/isolated.ts': [],
    });
    expect(
      compare(
        cruiser([
          { source: 'src/a.ts', dependencies: [] },
          { source: 'src/b.ts', dependencies: [] },
          { source: 'src/isolated.ts', dependencies: [] },
        ]),
        unresolvedMadge,
      ).unavailableReasons,
    ).toContain('madge_unresolved_local_dependency');
    expect(
      compare(
        cruiser([
          { source: 'src/a.ts', dependencies: [] },
          { source: 'src/b.ts', dependencies: [] },
          { source: 'src/isolated.ts', dependencies: [] },
        ]),
        madge({}, revision, false),
      ).unavailableReasons,
    ).toContain('madge_incomplete');
  });

  it('uses the existing cycle comparator as an oracle for equivalent complete graphs', () => {
    const base = [
      { module: 'src/a.ts', imports: ['src/b.ts'] },
      { module: 'src/b.ts', imports: [] },
      { module: 'src/isolated.ts', imports: [] },
    ];
    const head = [
      { module: 'src/a.ts', imports: ['src/b.ts'] },
      { module: 'src/b.ts', imports: ['src/a.ts'] },
      { module: 'src/isolated.ts', imports: [] },
    ];
    expect(compareEquivalentImportExtractorCycles(base, head).cycles).toEqual([
      {
        status: 'new',
        modules: ['src/a.ts', 'src/b.ts'],
        witness: ['src/a.ts', 'src/b.ts', 'src/a.ts'],
      },
    ]);
  });
});
