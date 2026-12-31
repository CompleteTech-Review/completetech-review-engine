import { describe, expect, it } from 'vitest';
import type { DependencyCruiserReportInput } from '../src/dependency-cruiser-inventory.js';
import {
  IMPORT_AGREEMENT_CYCLE_WITNESS_VERSION,
  compareImportAgreementCycles,
  type ImportAgreementRevisionInput,
} from '../src/import-agreement-cycle-witness.js';
import type { MadgeImportSnapshotInput } from '../src/madge-import-graph.js';

const baseRev = 'a'.repeat(40);
const headRev = 'b'.repeat(40);

function makeCruiser(
  repositoryFiles: readonly string[],
  adjacency: Record<string, readonly string[]>,
  extractionComplete = true,
): DependencyCruiserReportInput {
  return {
    repositoryFiles: [...repositoryFiles],
    modules: repositoryFiles.map((source) => ({
      source,
      dependencies: (adjacency[source] ?? []).map((resolved) => ({
        kind: 'local' as const,
        resolved,
      })),
    })),
    extractionComplete,
  };
}

function makeMadge(
  adjacency: Record<string, readonly string[]>,
  revision: string,
  complete = true,
): MadgeImportSnapshotInput {
  return {
    adjacency,
    toolVersion: 'madge@8.0.0',
    revision,
    complete,
  };
}

function makeRevision(
  revision: string,
  fileScope: readonly string[],
  cruiserAdj: Record<string, readonly string[]>,
  madgeAdj: Record<string, readonly string[]>,
): ImportAgreementRevisionInput {
  return {
    revision,
    fileScope,
    dependencyCruiser: makeCruiser(fileScope, cruiserAdj),
    madge: makeMadge(madgeAdj, revision),
  };
}

function assertClosedWitnessInBoth(
  witness: readonly string[],
  cruiserAdj: Record<string, readonly string[]>,
  madgeAdj: Record<string, readonly string[]>,
): void {
  expect(witness.length).toBeGreaterThanOrEqual(2);
  expect(witness[0]).toBe(witness[witness.length - 1]);
  for (let index = 0; index < witness.length - 1; index++) {
    const source = witness[index]!;
    const target = witness[index + 1]!;
    expect(cruiserAdj[source] ?? []).toContain(target);
    expect(madgeAdj[source] ?? []).toContain(target);
  }
}

describe('import agreement cycle witness', () => {
  it('returns an agreed new cycle witness supported by both extractors', () => {
    const scope = ['src/a.ts', 'src/b.ts', 'src/c.ts'];
    const baseAdj = { 'src/a.ts': ['src/b.ts'], 'src/b.ts': ['src/c.ts'], 'src/c.ts': [] };
    const headAdj = {
      'src/a.ts': ['src/b.ts'],
      'src/b.ts': ['src/c.ts'],
      'src/c.ts': ['src/a.ts'],
    };

    const result = compareImportAgreementCycles({
      base: makeRevision(baseRev, scope, baseAdj, baseAdj),
      head: makeRevision(headRev, scope, headAdj, headAdj),
    });

    expect(result.adapterVersion).toBe(IMPORT_AGREEMENT_CYCLE_WITNESS_VERSION);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.sources).toEqual(['dependency_cruiser', 'madge']);
    expect(result.available).toBe(true);
    expect(result.status).toBe('agreed');
    expect(result.base.hasDisagreement).toBe(false);
    expect(result.head.hasDisagreement).toBe(false);
    expect(result.existingCycles).toEqual([]);
    expect(result.extractorOnlyNewCycles).toEqual([]);
    expect(result.newCycles).toEqual([
      {
        status: 'new',
        modules: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
        witness: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/a.ts'],
      },
    ]);
    assertClosedWitnessInBoth(result.newCycles[0]!.witness, headAdj, headAdj);
  });

  it('retains a shared closed witness when extractors have different witnesses in the same component', () => {
    const scope = ['src/a.ts', 'src/b.ts', 'src/c.ts'];
    const baseAdj = { 'src/a.ts': [], 'src/b.ts': [], 'src/c.ts': [] };
    // dependency-cruiser sees both a->c and the 3-cycle a->b->c->a;
    // Madge sees only a->b->c->a. Both share the component {a, b, c} and witness a->b->c->a.
    const headCruiser = {
      'src/a.ts': ['src/b.ts', 'src/c.ts'],
      'src/b.ts': ['src/c.ts'],
      'src/c.ts': ['src/a.ts'],
    };
    const headMadge = {
      'src/a.ts': ['src/b.ts'],
      'src/b.ts': ['src/c.ts'],
      'src/c.ts': ['src/a.ts'],
    };

    const result = compareImportAgreementCycles({
      base: makeRevision(baseRev, scope, baseAdj, baseAdj),
      head: makeRevision(headRev, scope, headCruiser, headMadge),
    });

    expect(result.available).toBe(true);
    expect(result.status).toBe('disagreed');
    expect(result.head.missingEdges).toEqual([
      { source: 'src/a.ts', target: 'src/c.ts', missingFrom: 'madge' },
    ]);
    expect(result.newCycles).toHaveLength(1);
    expect(result.newCycles[0]!.modules).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    assertClosedWitnessInBoth(result.newCycles[0]!.witness, headCruiser, headMadge);
    expect(result.extractorOnlyNewCycles).toEqual([]);
  });

  it('does not infer agreement from matching component membership when directed edges are disjoint', () => {
    const scope = ['src/a.ts', 'src/b.ts', 'src/c.ts'];
    const baseAdj = { 'src/a.ts': [], 'src/b.ts': [], 'src/c.ts': [] };
    // Both extractors have the exact same SCC {a, b, c} with opposite orientations.
    const headCruiser = {
      'src/a.ts': ['src/b.ts'],
      'src/b.ts': ['src/c.ts'],
      'src/c.ts': ['src/a.ts'],
    };
    const headMadge = {
      'src/a.ts': ['src/c.ts'],
      'src/b.ts': ['src/a.ts'],
      'src/c.ts': ['src/b.ts'],
    };

    const result = compareImportAgreementCycles({
      base: makeRevision(baseRev, scope, baseAdj, baseAdj),
      head: makeRevision(headRev, scope, headCruiser, headMadge),
    });

    expect(result.available).toBe(true);
    expect(result.status).toBe('disagreed');
    expect(result.newCycles).toEqual([]);
    expect(result.extractorOnlyNewCycles).toEqual([
      {
        extractor: 'dependency_cruiser',
        modules: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
        witness: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/a.ts'],
      },
      {
        extractor: 'madge',
        modules: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
        witness: ['src/a.ts', 'src/c.ts', 'src/b.ts', 'src/a.ts'],
      },
    ]);
  });

  it('reports disagreement without a cycle when one extractor is missing the closing edge', () => {
    const scope = ['src/a.ts', 'src/b.ts', 'src/c.ts'];
    const baseAdj = { 'src/a.ts': ['src/b.ts'], 'src/b.ts': ['src/c.ts'], 'src/c.ts': [] };
    const headCruiser = {
      'src/a.ts': ['src/b.ts'],
      'src/b.ts': ['src/c.ts'],
      'src/c.ts': ['src/a.ts'],
    };
    const headMadge = {
      'src/a.ts': ['src/b.ts'],
      'src/b.ts': ['src/c.ts'],
      'src/c.ts': [],
    };

    const result = compareImportAgreementCycles({
      base: makeRevision(baseRev, scope, baseAdj, baseAdj),
      head: makeRevision(headRev, scope, headCruiser, headMadge),
    });

    expect(result.available).toBe(true);
    expect(result.status).toBe('disagreed');
    expect(result.base.hasDisagreement).toBe(false);
    expect(result.head.hasDisagreement).toBe(true);
    expect(result.head.unavailableReasons).toEqual([]);
    expect(result.head.missingEdges).toEqual([
      { source: 'src/c.ts', target: 'src/a.ts', missingFrom: 'madge' },
    ]);
    expect(result.newCycles).toEqual([]);
    expect(result.extractorOnlyNewCycles).toEqual([
      {
        extractor: 'dependency_cruiser',
        modules: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
        witness: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/a.ts'],
      },
    ]);
  });

  it('handles removed modules between base and head using each revision scope', () => {
    const baseScope = ['src/a.ts', 'src/b.ts', 'src/removed.ts'];
    const headScope = ['src/a.ts', 'src/b.ts'];
    const baseAdj = {
      'src/a.ts': ['src/b.ts'],
      'src/b.ts': ['src/removed.ts'],
      'src/removed.ts': ['src/a.ts'],
    };
    const headAdj = {
      'src/a.ts': ['src/b.ts'],
      'src/b.ts': ['src/a.ts'],
    };

    const result = compareImportAgreementCycles({
      base: makeRevision(baseRev, baseScope, baseAdj, baseAdj),
      head: makeRevision(headRev, headScope, headAdj, headAdj),
    });

    expect(result.available).toBe(true);
    expect(result.status).toBe('agreed');
    expect(result.base.fileScope).toEqual(baseScope);
    expect(result.head.fileScope).toEqual(headScope);
    // a and b were already mutually reachable in base via removed.ts.
    expect(result.newCycles).toEqual([]);
    expect(result.existingCycles).toEqual([
      {
        status: 'existing',
        modules: ['src/a.ts', 'src/b.ts'],
        witness: ['src/a.ts', 'src/b.ts', 'src/a.ts'],
      },
    ]);

    // When a module is removed and a brand-new cycle is introduced among remaining modules:
    const cleanBaseAdj = {
      'src/a.ts': ['src/removed.ts'],
      'src/b.ts': [],
      'src/removed.ts': [],
    };
    const withNewCycle = compareImportAgreementCycles({
      base: makeRevision(baseRev, baseScope, cleanBaseAdj, cleanBaseAdj),
      head: makeRevision(headRev, headScope, headAdj, headAdj),
    });
    expect(withNewCycle.status).toBe('agreed');
    expect(withNewCycle.newCycles).toEqual([
      {
        status: 'new',
        modules: ['src/a.ts', 'src/b.ts'],
        witness: ['src/a.ts', 'src/b.ts', 'src/a.ts'],
      },
    ]);
  });

  it('tracks agreed and disagreed self imports', () => {
    const scope = ['src/a.ts', 'src/b.ts'];
    const baseAdj = { 'src/a.ts': [], 'src/b.ts': [] };
    const headAgreed = { 'src/a.ts': ['src/a.ts'], 'src/b.ts': [] };

    const agreed = compareImportAgreementCycles({
      base: makeRevision(baseRev, scope, baseAdj, baseAdj),
      head: makeRevision(headRev, scope, headAgreed, headAgreed),
    });

    expect(agreed.status).toBe('agreed');
    expect(agreed.newCycles).toEqual([
      {
        status: 'new',
        modules: ['src/a.ts'],
        witness: ['src/a.ts', 'src/a.ts'],
      },
    ]);

    const headOnlyCruiser = { 'src/a.ts': ['src/a.ts'], 'src/b.ts': [] };
    const headOnlyMadge = { 'src/a.ts': [], 'src/b.ts': [] };
    const disagreed = compareImportAgreementCycles({
      base: makeRevision(baseRev, scope, baseAdj, baseAdj),
      head: makeRevision(headRev, scope, headOnlyCruiser, headOnlyMadge),
    });

    expect(disagreed.status).toBe('disagreed');
    expect(disagreed.newCycles).toEqual([]);
    expect(disagreed.head.missingEdges).toEqual([
      { source: 'src/a.ts', target: 'src/a.ts', missingFrom: 'madge' },
    ]);
    expect(disagreed.extractorOnlyNewCycles).toEqual([
      {
        extractor: 'dependency_cruiser',
        modules: ['src/a.ts'],
        witness: ['src/a.ts', 'src/a.ts'],
      },
    ]);
  });

  it('produces identical output for reordered reports, duplicate edges, and external deps', () => {
    const scopeA = ['src/a.ts', 'src/b.ts', 'src/c.ts'];
    const scopeB = ['src/c.ts', 'src/a.ts', 'src/b.ts'];
    const baseAdj = { 'src/a.ts': [], 'src/b.ts': [], 'src/c.ts': [] };

    const first = compareImportAgreementCycles({
      base: makeRevision(baseRev, scopeA, baseAdj, baseAdj),
      head: {
        revision: headRev,
        fileScope: scopeA,
        dependencyCruiser: {
          repositoryFiles: scopeA,
          extractionComplete: true,
          modules: [
            {
              source: 'src/a.ts',
              dependencies: [
                { kind: 'external', resolved: 'node:fs' },
                { kind: 'local', resolved: 'src/b.ts' },
                { kind: 'local', resolved: 'src/b.ts' },
              ],
            },
            { source: 'src/b.ts', dependencies: [{ kind: 'local', resolved: 'src/c.ts' }] },
            { source: 'src/c.ts', dependencies: [{ kind: 'local', resolved: 'src/a.ts' }] },
          ],
        },
        madge: makeMadge(
          {
            'src/a.ts': ['src/b.ts', 'src/b.ts'],
            'src/b.ts': ['src/c.ts'],
            'src/c.ts': ['src/a.ts'],
          },
          headRev,
        ),
      },
    });

    const second = compareImportAgreementCycles({
      base: makeRevision(baseRev, scopeB, baseAdj, baseAdj),
      head: {
        revision: headRev,
        fileScope: scopeB,
        dependencyCruiser: {
          repositoryFiles: scopeB,
          extractionComplete: true,
          modules: [
            { source: 'src/c.ts', dependencies: [{ kind: 'local', resolved: 'src/a.ts' }] },
            { source: 'src/b.ts', dependencies: [{ kind: 'local', resolved: 'src/c.ts' }] },
            {
              source: 'src/a.ts',
              dependencies: [
                { kind: 'local', resolved: 'src/b.ts' },
                { kind: 'external', resolved: 'node:path' },
              ],
            },
          ],
        },
        madge: makeMadge(
          {
            'src/c.ts': ['src/a.ts'],
            'src/a.ts': ['src/b.ts'],
            'src/b.ts': ['src/c.ts'],
          },
          headRev,
        ),
      },
    });

    expect(second).toEqual(first);
  });

  it('distinguishes incomplete extraction, revision mismatch, and scope mismatch from disagreement', () => {
    const scope = ['src/a.ts', 'src/b.ts'];
    const baseAdj = { 'src/a.ts': [], 'src/b.ts': [] };
    const headAdj = { 'src/a.ts': ['src/b.ts'], 'src/b.ts': ['src/a.ts'] };

    const incompleteCruiser = compareImportAgreementCycles({
      base: makeRevision(baseRev, scope, baseAdj, baseAdj),
      head: {
        revision: headRev,
        fileScope: scope,
        dependencyCruiser: makeCruiser(scope, headAdj, false),
        madge: makeMadge(headAdj, headRev),
      },
    });

    expect(incompleteCruiser.available).toBe(false);
    expect(incompleteCruiser.status).toBe('unavailable');
    expect(incompleteCruiser.newCycles).toEqual([]);
    expect(incompleteCruiser.extractorOnlyNewCycles).toEqual([]);
    expect(incompleteCruiser.head.unavailableReasons).toEqual([
      'dependency_cruiser_extraction_incomplete',
    ]);
    expect(incompleteCruiser.head.hasDisagreement).toBe(false);

    const staleMadge = compareImportAgreementCycles({
      base: makeRevision(baseRev, scope, baseAdj, baseAdj),
      head: {
        revision: headRev,
        fileScope: scope,
        dependencyCruiser: makeCruiser(scope, headAdj),
        madge: makeMadge(headAdj, 'c'.repeat(40)),
      },
    });

    expect(staleMadge.available).toBe(false);
    expect(staleMadge.status).toBe('unavailable');
    expect(staleMadge.head.unavailableReasons).toContain('revision_mismatch');

    const scopeMismatch = compareImportAgreementCycles({
      base: makeRevision(baseRev, scope, baseAdj, baseAdj),
      head: {
        revision: headRev,
        fileScope: scope,
        dependencyCruiser: makeCruiser(['src/a.ts'], { 'src/a.ts': [] }),
        madge: makeMadge(headAdj, headRev),
      },
    });

    expect(scopeMismatch.available).toBe(false);
    expect(scopeMismatch.status).toBe('unavailable');
    expect(scopeMismatch.head.unavailableReasons).toContain('file_scope_mismatch');
  });

  it('rejects malformed inputs and out-of-bounds file scopes', () => {
    const scope = ['src/a.ts'];
    const validRev = makeRevision(baseRev, scope, { 'src/a.ts': [] }, { 'src/a.ts': [] });

    expect(() =>
      compareImportAgreementCycles(
        null as unknown as Parameters<typeof compareImportAgreementCycles>[0],
      ),
    ).toThrow('invalid import agreement cycle witness input');

    expect(() =>
      compareImportAgreementCycles({
        base: { ...validRev, revision: 'not-a-sha' },
        head: validRev,
      }),
    ).toThrow('invalid import agreement cycle witness input');

    expect(() =>
      compareImportAgreementCycles({
        base: { ...validRev, fileScope: ['src/a.ts', 'src/a.ts'] },
        head: validRev,
      }),
    ).toThrow('invalid import agreement cycle witness input');

    const tooManyFiles = Array.from({ length: 1001 }, (_, i) => `src/f${i}.ts`);
    expect(() =>
      compareImportAgreementCycles({
        base: makeRevision(baseRev, tooManyFiles, {}, {}),
        head: validRev,
      }),
    ).toThrow('invalid import agreement cycle witness input');
  });

  it('treats missing module from one extractor as disagreement on the intersection', () => {
    const scope = ['src/a.ts', 'src/b.ts', 'src/c.ts'];
    const baseAdj = { 'src/a.ts': [], 'src/b.ts': [], 'src/c.ts': [] };
    const headCruiser = {
      'src/a.ts': ['src/b.ts'],
      'src/b.ts': ['src/a.ts'],
      'src/c.ts': [],
    };
    const headMadge = {
      'src/a.ts': ['src/b.ts'],
      'src/b.ts': ['src/a.ts'],
    };

    const result = compareImportAgreementCycles({
      base: makeRevision(baseRev, scope, baseAdj, baseAdj),
      head: makeRevision(headRev, scope, headCruiser, headMadge),
    });

    expect(result.available).toBe(true);
    expect(result.status).toBe('disagreed');
    expect(result.head.missingModules).toEqual([{ module: 'src/c.ts', missingFrom: 'madge' }]);
    expect(result.newCycles).toEqual([
      {
        status: 'new',
        modules: ['src/a.ts', 'src/b.ts'],
        witness: ['src/a.ts', 'src/b.ts', 'src/a.ts'],
      },
    ]);
  });
});
