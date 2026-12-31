import { describe, expect, it } from 'vitest';
import {
  evaluateReuseMoveMetadataLoss,
  ReuseMoveMetadataLossError,
} from '../src/reuse-move-metadata-loss.js';
import type { ReuseFileCoverageInput } from '../src/reuse-file-coverage.js';

const provenance = { origin: 'executed' as const, tool: 'reuse', version: '4.0.3' };
const snapshot = (
  inventory: string[],
  observations: Array<{ path: string; hasLicense: boolean; hasCopyright: boolean }>,
  complete = true,
  origin: 'executed' | 'caller_claimed' | 'model_inferred' = 'executed',
): ReuseFileCoverageInput => ({
  inventory,
  observations,
  complete,
  provenance: { ...provenance, origin },
});
const run = (
  before: ReuseFileCoverageInput,
  after: ReuseFileCoverageInput,
  renames = [{ from: 'old/a.ts', to: 'new/a.ts' }],
) => evaluateReuseMoveMetadataLoss({ before, after, renames });

describe('evaluateReuseMoveMetadataLoss', () => {
  it('detects a moved file losing copyright independently from preserved license coverage', () => {
    const result = run(
      snapshot(['old/a.ts'], [{ path: 'old/a.ts', hasLicense: true, hasCopyright: true }]),
      snapshot(['new/a.ts'], [{ path: 'new/a.ts', hasLicense: true, hasCopyright: false }]),
    );
    expect(result).toMatchObject({
      licenseCoverageLosses: 0,
      copyrightCoverageLosses: 1,
      comparedMoves: 1,
    });
    expect(result.diagnostics).toEqual([
      { code: 'copyright-coverage-lost', from: 'old/a.ts', to: 'new/a.ts' },
    ]);
    expect(result.provenance).toEqual({ before: provenance, after: provenance });
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('recognizes preserved effective coverage supplied by a new declaration', () => {
    const result = run(
      snapshot(['old/a.ts'], [{ path: 'old/a.ts', hasLicense: true, hasCopyright: true }]),
      snapshot(['new/a.ts'], [{ path: 'new/a.ts', hasLicense: true, hasCopyright: true }]),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.licenseCoverageLosses).toBe(0);
    expect(result.copyrightCoverageLosses).toBe(0);
  });

  it('compares path swaps through explicit one-to-one identity mappings', () => {
    const result = evaluateReuseMoveMetadataLoss({
      before: snapshot(
        ['a.ts', 'b.ts'],
        [
          { path: 'a.ts', hasLicense: true, hasCopyright: true },
          { path: 'b.ts', hasLicense: true, hasCopyright: false },
        ],
      ),
      after: snapshot(
        ['a.ts', 'b.ts'],
        [
          { path: 'a.ts', hasLicense: false, hasCopyright: true },
          { path: 'b.ts', hasLicense: true, hasCopyright: true },
        ],
      ),
      renames: [
        { from: 'a.ts', to: 'b.ts' },
        { from: 'b.ts', to: 'a.ts' },
      ],
    });
    expect(result.licenseCoverageLosses).toBe(1);
    expect(result.copyrightCoverageLosses).toBe(0);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'license-coverage-lost',
      from: 'b.ts',
      to: 'a.ts',
    });
  });

  it('rejects rename maps with conflicting source or destination identities', () => {
    const before = snapshot(['a.ts', 'b.ts'], []);
    const after = snapshot(['x.ts', 'y.ts'], []);
    expect(() =>
      evaluateReuseMoveMetadataLoss({
        before,
        after,
        renames: [
          { from: 'a.ts', to: 'x.ts' },
          { from: 'a.ts', to: 'y.ts' },
        ],
      }),
    ).toThrow(ReuseMoveMetadataLossError);
    expect(() =>
      evaluateReuseMoveMetadataLoss({
        before,
        after,
        renames: [
          { from: 'a.ts', to: 'x.ts' },
          { from: 'b.ts', to: 'x.ts' },
        ],
      }),
    ).toThrow(ReuseMoveMetadataLossError);
  });

  it('does not infer a move from an unrelated deletion and addition', () => {
    const result = run(
      snapshot(
        ['deleted/old.ts'],
        [{ path: 'deleted/old.ts', hasLicense: true, hasCopyright: true }],
      ),
      snapshot(
        ['added/new.ts'],
        [{ path: 'added/new.ts', hasLicense: false, hasCopyright: false }],
      ),
      [],
    );
    expect(result.comparedMoves).toBe(0);
    expect(result.diagnostics).toEqual([]);
  });

  it('leaves unobserved files in incomplete reports unresolved and preserves weaker provenance', () => {
    const result = run(
      snapshot(['old/a.ts'], [], false, 'executed'),
      snapshot(
        ['new/a.ts'],
        [{ path: 'new/a.ts', hasLicense: false, hasCopyright: false }],
        false,
        'caller_claimed',
      ),
    );
    expect(result).toMatchObject({
      unresolvedMoves: 1,
      comparedMoves: 0,
      evidenceLevel: 'model_inferred',
    });
    expect(result.diagnostics).toEqual([
      { code: 'unresolved-observation', from: 'old/a.ts', to: 'new/a.ts' },
    ]);
  });

  it('bounds diagnostics deterministically and keeps caller claims from becoming executed evidence', () => {
    const paths = Array.from({ length: 110 }, (_, i) => `old/${String(i).padStart(3, '0')}.ts`);
    const targets = paths.map((path) => path.replace('old/', 'new/'));
    const result = evaluateReuseMoveMetadataLoss({
      before: snapshot(
        paths,
        paths.map((path) => ({ path, hasLicense: true, hasCopyright: true })),
        true,
        'caller_claimed',
      ),
      after: snapshot(
        targets,
        targets.map((path) => ({ path, hasLicense: false, hasCopyright: false })),
        true,
        'executed',
      ),
      renames: paths.map((from, i) => ({ from, to: targets[i]! })).reverse(),
    });
    expect(result.provenance.before.origin).toBe('caller_claimed');
    expect(result.provenance.after.origin).toBe('executed');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.totalDiagnostics).toBe(220);
    expect(result.diagnostics).toHaveLength(200);
    expect(result.diagnosticsTruncated).toBe(true);
    expect(result.diagnostics).toEqual(
      [...result.diagnostics].sort(
        (a, b) =>
          a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.code.localeCompare(b.code),
      ),
    );
  });
});
