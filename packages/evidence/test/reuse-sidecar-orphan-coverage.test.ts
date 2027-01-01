import { describe, expect, it } from 'vitest';
import {
  REUSE_SIDECAR_ORPHAN_COVERAGE_VERSION,
  evaluateReuseSidecarOrphanCoverage,
  type ReuseSidecarOrphanCoverageInput,
  type ReuseSidecarSnapshot,
} from '../src/reuse-sidecar-orphan-coverage.js';
import { ReuseCoverageError } from '../src/reuse-file-coverage.js';

const provenance = { origin: 'executed', tool: 'reuse', version: '4.0.3' } as const;
const file = (path: string, hasLicense: boolean, hasCopyright = true) => ({
  path,
  observed: true,
  hasLicense,
  hasCopyright,
});
const snapshot = (
  files: ReuseSidecarSnapshot['files'],
  sidecars: ReuseSidecarSnapshot['sidecars'] = [],
): ReuseSidecarSnapshot => ({
  complete: true,
  files,
  sidecars,
});
const input = (
  before: ReuseSidecarSnapshot,
  after: ReuseSidecarSnapshot,
  movedFiles: ReuseSidecarOrphanCoverageInput['movedFiles'],
): ReuseSidecarOrphanCoverageInput => ({
  before,
  after,
  movedFiles,
  provenance,
});

describe('evaluateReuseSidecarOrphanCoverage', () => {
  it('reports an unmoved old sidecar with the newly uncovered trusted rename destination', () => {
    const result = evaluateReuseSidecarOrphanCoverage(
      input(
        snapshot(
          [file('src/old.ts', true)],
          [{ path: 'src/old.ts.license', targetPath: 'src/old.ts' }],
        ),
        snapshot(
          [file('src/new.ts', false)],
          [{ path: 'src/old.ts.license', targetPath: 'src/old.ts' }],
        ),
        [{ from: 'src/old.ts', to: 'src/new.ts' }],
      ),
    );
    expect(result.validatorVersion).toBe(REUSE_SIDECAR_ORPHAN_COVERAGE_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      { code: 'newly-uncovered-license', path: 'src/new.ts', beforePath: 'src/old.ts' },
      {
        code: 'orphaned-license-sidecar',
        path: 'src/old.ts.license',
        targetPath: 'src/old.ts',
        destinationPath: 'src/new.ts',
      },
    ]);
  });

  it('does not report an orphan when the old name is reused by another file', () => {
    const result = evaluateReuseSidecarOrphanCoverage(
      input(
        snapshot([file('old.ts', true)], [{ path: 'old.ts.license', targetPath: 'old.ts' }]),
        snapshot(
          [file('old.ts', true), file('new.ts', false)],
          [{ path: 'old.ts.license', targetPath: 'old.ts' }],
        ),
        [{ from: 'old.ts', to: 'new.ts' }],
      ),
    );
    expect(result.diagnostics).toEqual([
      { code: 'newly-uncovered-license', path: 'new.ts', beforePath: 'old.ts' },
    ]);
  });

  it('keeps paths case sensitive and accepts a sidecar moved with the target', () => {
    const caseResult = evaluateReuseSidecarOrphanCoverage(
      input(
        snapshot([file('A.ts', true)], [{ path: 'A.ts.license', targetPath: 'A.ts' }]),
        snapshot([file('a.ts', false)], [{ path: 'A.ts.license', targetPath: 'A.ts' }]),
        [{ from: 'A.ts', to: 'a.ts' }],
      ),
    );
    expect(caseResult.diagnostics).toHaveLength(2);
    const movedResult = evaluateReuseSidecarOrphanCoverage(
      input(
        snapshot([file('old.ts', true)], [{ path: 'old.ts.license', targetPath: 'old.ts' }]),
        snapshot([file('new.ts', true)], [{ path: 'new.ts.license', targetPath: 'new.ts' }]),
        [{ from: 'old.ts', to: 'new.ts' }],
      ),
    );
    expect(movedResult.diagnostics).toEqual([]);
  });

  it('uses effective metadata so partial loss, directory coverage, and embedded metadata are respected', () => {
    const result = evaluateReuseSidecarOrphanCoverage(
      input(
        snapshot([file('old.ts', true, true)], [{ path: 'old.ts.license', targetPath: 'old.ts' }]),
        snapshot([file('new.ts', true, false)], [{ path: 'old.ts.license', targetPath: 'old.ts' }]),
        [{ from: 'old.ts', to: 'new.ts' }],
      ),
    );
    expect(result.diagnostics).toEqual([
      { code: 'newly-uncovered-copyright', path: 'new.ts', beforePath: 'old.ts' },
    ]);
  });

  it('ignores unrelated deletes and does not claim missing coverage in incomplete inventories', () => {
    const deleted = evaluateReuseSidecarOrphanCoverage(
      input(
        snapshot([file('old.ts', true)], [{ path: 'old.ts.license', targetPath: 'old.ts' }]),
        snapshot([], [{ path: 'old.ts.license', targetPath: 'old.ts' }]),
        [],
      ),
    );
    expect(deleted.diagnostics).toEqual([]);
    const partial = evaluateReuseSidecarOrphanCoverage(
      input(
        snapshot([file('old.ts', true)], [{ path: 'old.ts.license', targetPath: 'old.ts' }]),
        {
          ...snapshot([file('new.ts', false)], [{ path: 'old.ts.license', targetPath: 'old.ts' }]),
          complete: false,
        },
        [{ from: 'old.ts', to: 'new.ts' }],
      ),
    );
    expect(partial.diagnostics).toEqual([]);
    expect(partial.complete).toBe(false);
  });

  it('rejects ambiguous rename and sidecar associations', () => {
    const before = snapshot([file('a.ts', true), file('b.ts', true)]);
    const after = snapshot([file('x.ts', false)]);
    expect(() =>
      evaluateReuseSidecarOrphanCoverage(
        input(before, after, [
          { from: 'a.ts', to: 'x.ts' },
          { from: 'b.ts', to: 'x.ts' },
        ]),
      ),
    ).toThrow(ReuseCoverageError);
    expect(() =>
      evaluateReuseSidecarOrphanCoverage(
        input(
          snapshot(
            [file('a.ts', true)],
            [
              { path: 'a.ts.license', targetPath: 'a.ts' },
              { path: 'a.ts.license', targetPath: 'a.ts' },
            ],
          ),
          after,
          [],
        ),
      ),
    ).toThrow(ReuseCoverageError);
  });
});
