import { describe, expect, it } from 'vitest';
import {
  evaluateReuseComponentLabelTransfer,
  REUSE_COMPONENT_LABEL_TRANSFER_VERSION,
  type ReuseComponentLabelSnapshot,
  type ReuseScopedDeclaration,
} from '../src/reuse-component-label-transfer.js';
import { ReuseCoverageError } from '../src/reuse-file-coverage.js';

const provenance = { origin: 'executed', tool: 'reuse', version: '4.0.3' } as const;
const path = 'src/shared.ts';
const file = (components: string[], packageId = 'alpha') => ({
  packageId,
  path,
  fileId: 'revision-one',
  components,
});
const declaration = (component: string, id = 'notice', packageId = 'alpha') => ({
  packageId,
  id,
  scope: 'component' as const,
  component,
  matchedPaths: [path],
});
const repository = {
  packageId: 'alpha',
  id: 'common',
  scope: 'repository',
  matchedPaths: [path],
} as const;
function snapshot(
  files: ReuseComponentLabelSnapshot['files'],
  declarations: readonly ReuseScopedDeclaration[] = [],
): ReuseComponentLabelSnapshot {
  return { complete: true, provenance, files, declarations };
}
const before = snapshot([file(['old'])], [declaration('old')]);
const after = snapshot([file(['new'])], [declaration('old')]);
const compare = (left = before, right = after) =>
  evaluateReuseComponentLabelTransfer({ before: left, after: right });

describe('evaluateReuseComponentLabelTransfer', () => {
  it('traces the loss of every applicable declaration even with unchanged paths and rules', () => {
    const rules = [
      declaration('old', 'second'),
      declaration('old'),
      declaration('other', 'foreign'),
    ];
    const result = compare(snapshot(before.files, rules), snapshot(after.files, rules));
    expect(result.validatorVersion).toBe(REUSE_COMPONENT_LABEL_TRANSFER_VERSION);
    expect(result.complete).toBe(true);
    expect(result.summary.newlyUncoveredFiles).toBe(1);
    expect(result.diagnostics).toEqual([
      {
        code: 'component-transfer-uncovered',
        packageId: 'alpha',
        path,
        fileId: 'revision-one',
        before: {
          components: ['old'],
          declarations: [
            { id: 'notice', scope: 'component', component: 'old' },
            { id: 'second', scope: 'component', component: 'old' },
          ],
        },
        after: { components: ['new'], declarations: [] },
      },
    ]);
  });

  it('requires a replacement to match the new membership and exact path', () => {
    const replacement = declaration('new', 'replacement');
    const result = compare(before, snapshot(after.files, [replacement]));
    expect(result.diagnostics).toEqual([]);
    expect(result.files[0]).toMatchObject({
      status: 'still_covered',
      after: { declarations: [{ id: 'replacement', component: 'new' }] },
    });
    const misses = { ...replacement, matchedPaths: ['src/Shared.ts', 'other/shared.ts'] };
    expect(compare(before, snapshot(after.files, [misses])).summary.newlyUncoveredFiles).toBe(1);
  });

  it('retains an applicable repository declaration across the transfer', () => {
    const rules = [...before.declarations, repository];
    const result = compare(snapshot(before.files, rules), snapshot(after.files, rules));
    expect(result.files[0]).toMatchObject({
      status: 'still_covered',
      after: { declarations: [{ id: 'common', scope: 'repository' }] },
    });
    expect(result.totalDiagnostics).toBe(0);
  });

  it('isolates identical paths, file IDs, component names and declaration IDs by package', () => {
    const left = snapshot(
      [file(['old'], 'beta'), file(['old'])],
      [declaration('old', 'notice', 'beta'), declaration('old')],
    );
    const right = snapshot(
      [file(['new']), file(['new'], 'beta')],
      [declaration('new', 'notice', 'beta'), { ...repository, packageId: 'beta' }],
    );
    const result = compare(left, right);
    expect(result.files.map((f) => [f.packageId, f.status])).toEqual([
      ['alpha', 'newly_uncovered'],
      ['beta', 'still_covered'],
    ]);
    expect(result.diagnostics.map((d) => d.packageId)).toEqual(['alpha']);
  });

  it('uses all shared memberships once, independent of input order, without mutating callers', () => {
    const rules = [declaration('shared', 'other'), declaration('old')];
    const left = snapshot([file(['shared', 'old'])], rules);
    const right = snapshot([file(['new', 'shared'])], rules);
    const original = structuredClone({ left, right });
    const result = compare(left, right);
    expect(result.files).toHaveLength(1);
    expect(result.files[0]).toMatchObject({
      status: 'still_covered',
      before: { components: ['old', 'shared'] },
      after: { components: ['new', 'shared'], declarations: [{ id: 'other' }] },
    });
    expect(result.diagnostics).toEqual([]);
    expect({ left, right }).toEqual(original);
    expect(
      compare(
        snapshot([file(['old', 'shared'])], rules.toReversed()),
        snapshot([file(['shared', 'new'])], rules.toReversed()),
      ),
    ).toEqual(result);
    expect(compare(left, snapshot(right.files)).summary.newlyUncoveredFiles).toBe(1);
  });

  it('excludes moves, additions, removals, changed identities and unchanged membership', () => {
    for (const files of [
      [],
      [{ ...file(['new']), path: 'moved.ts' }],
      [file(['new'], 'beta')],
      [{ ...file(['new']), fileId: 'revision-two' }],
      [file(['old'])],
      [file(['old', 'new'])],
    ]) {
      expect(compare(before, snapshot(files)).files).toEqual([]);
    }
    expect(compare(snapshot([file(['a', 'b'])]), snapshot([file(['b', 'a'])])).files).toEqual([]);
    const result = compare(snapshot(before.files, [declaration('unrelated')]), after);
    expect(result.files[0]?.status).toBe('previously_uncovered');
    expect(result.diagnostics).toEqual([]);
  });

  it('separates partial inventories, absent rows and unknown membership from losses', () => {
    for (const result of [
      compare({ ...before, complete: false }),
      compare(before, { ...after, complete: false }),
      compare(before, { ...after, files: [], complete: false }),
      compare({ ...before, files: [], complete: false }),
      compare(snapshot([file([])])),
      compare(before, snapshot([file([])])),
    ]) {
      expect(result.complete).toBe(false);
      expect(result.summary).toMatchObject({ uncertainFiles: 1, newlyUncoveredFiles: 0 });
      expect(result.files[0]?.status).toBe('uncertain');
      expect(result.diagnostics[0]?.code).toMatch(/^(partial-inventory|unknown-assignment)$/);
    }
  });

  it('keeps unknown assignments local and records which side of a partial pair is absent', () => {
    const left = snapshot(
      [file(['old']), file(['old'], 'beta')],
      [declaration('old'), declaration('old', 'notice', 'beta')],
    );
    const result = compare(left, snapshot([file([]), file(['new'], 'beta')]));
    expect(result.summary).toMatchObject({ uncertainFiles: 1, newlyUncoveredFiles: 1 });
    expect(result.diagnostics.map(({ code }) => code)).toEqual([
      'unknown-assignment',
      'component-transfer-uncovered',
    ]);
    const partial = compare(before, { ...after, files: [], complete: false });
    expect(partial.diagnostics[0]).toMatchObject({
      code: 'partial-inventory',
      before: { components: ['old'] },
      after: null,
    });
  });

  it('preserves both provenance records and applies the weaker evidence ceiling', () => {
    expect(compare().evidenceLevel).toBe('static_tool');
    for (const origin of ['caller_claimed', 'model_inferred'] as const) {
      const weaker = { ...provenance, origin };
      const result = compare({ ...before, provenance: weaker });
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.provenance).toEqual({ before: weaker, after: provenance });
      expect(compare(before, { ...after, provenance: weaker }).evidenceLevel).toBe(
        'model_inferred',
      );
    }
  });

  it('captures each field once and copies only declaration references and provenance fields', () => {
    let reads = 0;
    const rule = {
      ...declaration('old'),
      get component() {
        return ++reads === 1 ? 'old' : 'other';
      },
      text: 'unused metadata',
    };
    const source = { ...provenance, origin: 'caller_claimed' as const, extra: 'unused metadata' };
    const result = compare({ ...snapshot(before.files, [rule]), provenance: source });
    expect(reads).toBe(1);
    expect(result.summary.newlyUncoveredFiles).toBe(1);
    expect(JSON.stringify(result)).not.toContain('unused metadata');
  });

  it('sorts before truncating diagnostics and retains exact counts', () => {
    const paths = Array.from({ length: 205 }, (_, i) => String(300 - i));
    const files = (component: string) => paths.map((path) => ({ ...file([component]), path }));
    const result = compare(
      snapshot(files('old'), [{ ...declaration('old'), matchedPaths: paths }]),
      snapshot(files('new')),
    );
    expect(result.summary.newlyUncoveredFiles).toBe(205);
    expect(result.totalDiagnostics).toBe(205);
    expect(result.diagnosticsTruncated).toBe(true);
    expect(result.diagnostics).toHaveLength(200);
    expect(result.diagnostics[0]?.path).toBe('100');
    expect(result.diagnostics.at(-1)?.path).toBe('299');
  });

  it('rejects malformed, duplicate or sparse input without including caller data in errors', () => {
    const invalid = [
      { complete: 1 },
      { provenance: { ...provenance, origin: 'unknown' } },
      { files: Array(1) },
      { files: [file(['old']), file(['new'])] },
      { files: [file(['old', 'old'])] },
      { files: [file(['x'.repeat(257)])] },
      { files: [file(['old'], ' alpha')] },
      { files: [file(['old\0new'])] },
      { files: [file(Array(1))] },
      { files: [{ ...file(['old']), path: 'a'.repeat(1025) }] },
      { files: [{ ...file(['old']), fileId: '' }] },
      { files: [{ ...file(['old']), path: '../private-marker' }] },
      { declarations: [repository, repository] },
      { declarations: [{ ...repository, component: 'old' }] },
      { declarations: [{ ...repository, scope: 'other' }] },
      { declarations: [{ ...repository, matchedPaths: [path, path] }] },
      { declarations: [{ ...repository, matchedPaths: ['a\\b'] }] },
      { declarations: [{ ...repository, matchedPaths: Array(1) }] },
    ];
    for (const fields of invalid) {
      const run = () => compare({ ...before, ...fields } as ReuseComponentLabelSnapshot);
      expect(run).toThrowError(ReuseCoverageError);
      expect(run).not.toThrowError(/private-marker/);
    }
  });

  it('shares the total text budget across both snapshots', () => {
    const files = Array.from({ length: 500 }, (_, i) => ({
      ...file(['old']),
      path: 'a'.repeat(1000) + String(i),
    }));
    const large = snapshot(files);
    expect(compare(large).files).toEqual([]);
    expect(() => compare(large, large)).toThrowError(
      expect.objectContaining({ code: 'resource-limit' }),
    );
  });

  it('bounds component identities, cumulative assignments and expanded declaration matches', () => {
    const names = Array.from({ length: 1000 }, (_, i) => String(i));
    const files = Array.from({ length: 10 }, (_, i) => ({ ...file(names), path: String(i) }));
    expect(compare(snapshot(files)).files).toEqual([]);
    for (const fields of [
      { files: [file([...names, 'extra'])] },
      { files: [...files, file(['1'])] },
      { files: Array(10_001) },
      { declarations: Array(5_001) },
      { declarations: [repository, { ...declaration('old'), matchedPaths: Array(20_000) }] },
    ]) {
      expect(() => compare({ ...before, ...fields })).toThrowError(
        expect.objectContaining({ code: 'resource-limit' }),
      );
    }
  });
});
