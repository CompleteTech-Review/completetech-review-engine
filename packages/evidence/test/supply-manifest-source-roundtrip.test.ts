import { describe, expect, it } from 'vitest';
import type {
  DependencyReviewBinding,
  DependencyReviewChange,
  DependencyReviewInput,
} from '../src/dependency-review-delta.js';
import {
  SUPPLY_MANIFEST_SOURCE_ROUNDTRIP_VERSION,
  SupplyManifestSourceRoundtripError,
  compareSupplyManifestSourceRoundtrips,
  type SupplyManifestSourceRoundtripStep,
} from '../src/supply-manifest-source-roundtrip.js';

const sha1 = 'a'.repeat(40);
const sha2 = 'b'.repeat(40);
const sha3 = 'c'.repeat(40);
const sha4 = 'd'.repeat(40);

const firstBinding: DependencyReviewBinding = {
  repository: 'acme/service',
  baseSha: sha1,
  headSha: sha2,
};

const secondBinding: DependencyReviewBinding = {
  repository: 'acme/service',
  baseSha: sha2,
  headSha: sha3,
};

function makeChange(
  binding: DependencyReviewBinding,
  overrides: Partial<DependencyReviewChange> = {},
): DependencyReviewChange {
  return {
    ...binding,
    packageName: 'left-pad',
    ecosystem: 'npm',
    manifest: 'packages/app/package-lock.json',
    action: 'removed',
    version: '1.3.0',
    source: 'https://registry.npmjs.org/',
    ...overrides,
  };
}

function makeStep(
  binding: DependencyReviewBinding,
  changes: readonly DependencyReviewChange[],
  complete = true,
  inputBinding: DependencyReviewBinding = binding,
): SupplyManifestSourceRoundtripStep {
  const input: DependencyReviewInput = {
    binding: inputBinding,
    complete,
    changes,
  };
  return { binding, input };
}

function makeSwitch(
  binding: DependencyReviewBinding,
  fromSource: string,
  toSource: string,
  overrides: Partial<DependencyReviewChange> = {},
): readonly DependencyReviewChange[] {
  return [
    makeChange(binding, { ...overrides, action: 'removed', source: fromSource }),
    makeChange(binding, { ...overrides, action: 'added', source: toSource }),
  ];
}

describe('compareSupplyManifestSourceRoundtrips', () => {
  it('classifies an exact reversal as restored with static disclaimers and frozen output', () => {
    const first = makeStep(
      firstBinding,
      makeSwitch(firstBinding, 'https://registry.npmjs.org/', 'https://mirror.example.com/npm/'),
    );
    const second = makeStep(
      secondBinding,
      makeSwitch(secondBinding, 'https://mirror.example.com/npm/', 'https://registry.npmjs.org/'),
    );

    const report = compareSupplyManifestSourceRoundtrips(first, second);

    expect(report.analyzerVersion).toBe(SUPPLY_MANIFEST_SOURCE_ROUNDTRIP_VERSION);
    expect(report.evidenceLevel).toBe('static_tool');
    expect(report.repository).toBe('acme/service');
    expect(report.firstBinding).toEqual(firstBinding);
    expect(report.secondBinding).toEqual(secondBinding);
    expect(report.firstComplete).toBe(true);
    expect(report.secondComplete).toBe(true);
    expect(report.completeness).toBe('complete');
    expect(report.status).toBe('complete');
    expect(report.summary).toEqual({
      entryCount: 1,
      restoredCount: 1,
      retainedCount: 0,
      switchedAgainCount: 0,
      inconclusiveCount: 0,
    });
    expect(report.restored).toEqual([
      {
        ecosystem: 'npm',
        packageName: 'left-pad',
        manifest: 'packages/app/package-lock.json',
        version: '1.3.0',
        status: 'restored',
        reason: 'exact_reversal',
        initialSource: 'https://registry.npmjs.org/',
        intermediateSource: 'https://mirror.example.com/npm/',
        finalSource: 'https://registry.npmjs.org/',
        firstChanged: true,
        secondChanged: true,
      },
    ]);
    expect(report.retained).toEqual([]);
    expect(report.switchedAgain).toEqual([]);
    expect(report.inconclusive).toEqual([]);
    expect(report.disclaimers.length).toBeGreaterThanOrEqual(2);
    expect('riskScore' in report).toBe(false);
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.entries)).toBe(true);
    expect(Object.isFrozen(report.restored)).toBe(true);
    expect(Object.isFrozen(report.restored[0])).toBe(true);
  });

  it('separates restored, retained and switched_again source changes', () => {
    const first = makeStep(firstBinding, [
      ...makeSwitch(firstBinding, 'https://a.example/', 'https://b.example/', {
        packageName: 'pkg-restored',
      }),
      ...makeSwitch(firstBinding, 'https://a.example/', 'https://b.example/', {
        packageName: 'pkg-retained',
      }),
      ...makeSwitch(firstBinding, 'https://a.example/', 'https://b.example/', {
        packageName: 'pkg-switched',
      }),
    ]);
    const second = makeStep(secondBinding, [
      ...makeSwitch(secondBinding, 'https://b.example/', 'https://a.example/', {
        packageName: 'pkg-restored',
      }),
      ...makeSwitch(secondBinding, 'https://b.example/', 'https://c.example/', {
        packageName: 'pkg-switched',
      }),
    ]);

    const report = compareSupplyManifestSourceRoundtrips(first, second);

    expect(report.status).toBe('complete');
    expect(report.summary).toEqual({
      entryCount: 3,
      restoredCount: 1,
      retainedCount: 1,
      switchedAgainCount: 1,
      inconclusiveCount: 0,
    });
    expect(report.restored[0]?.packageName).toBe('pkg-restored');
    expect(report.retained[0]).toMatchObject({
      packageName: 'pkg-retained',
      status: 'retained',
      reason: 'no_followup_change',
      initialSource: 'https://a.example/',
      intermediateSource: 'https://b.example/',
      finalSource: 'https://b.example/',
      firstChanged: true,
      secondChanged: false,
    });
    expect(report.switchedAgain[0]).toMatchObject({
      packageName: 'pkg-switched',
      status: 'switched_again',
      reason: 'followup_source_switch',
      initialSource: 'https://a.example/',
      intermediateSource: 'https://b.example/',
      finalSource: 'https://c.example/',
      firstChanged: true,
      secondChanged: true,
    });
  });

  it('keeps same-name packages in other manifests and ecosystems separate', () => {
    const first = makeStep(firstBinding, [
      ...makeSwitch(firstBinding, 'https://a.example/', 'https://b.example/', {
        manifest: 'apps/web/package-lock.json',
      }),
      ...makeSwitch(firstBinding, 'https://a.example/', 'https://b.example/', {
        manifest: 'packages/app/package-lock.json',
      }),
      ...makeSwitch(firstBinding, 'https://pypi.org/simple', 'https://mirror.example/pypi', {
        ecosystem: 'pypi',
        manifest: 'packages/app/package-lock.json',
      }),
    ]);
    const second = makeStep(secondBinding, [
      ...makeSwitch(secondBinding, 'https://b.example/', 'https://a.example/', {
        manifest: 'apps/web/package-lock.json',
      }),
    ]);

    const report = compareSupplyManifestSourceRoundtrips(first, second);

    expect(report.status).toBe('complete');
    expect(report.restored.map((e) => [e.ecosystem, e.manifest])).toEqual([
      ['npm', 'apps/web/package-lock.json'],
    ]);
    expect(report.retained.map((e) => [e.ecosystem, e.manifest])).toEqual([
      ['npm', 'packages/app/package-lock.json'],
      ['pypi', 'packages/app/package-lock.json'],
    ]);
  });

  it('treats incomplete first, second, or both deltas conservatively', () => {
    const firstChanges = makeSwitch(firstBinding, 'https://a.example/', 'https://b.example/');
    const secondChanges = makeSwitch(secondBinding, 'https://b.example/', 'https://a.example/');

    const incompleteFirst = compareSupplyManifestSourceRoundtrips(
      makeStep(firstBinding, firstChanges, false),
      makeStep(secondBinding, secondChanges, true),
    );
    expect(incompleteFirst.completeness).toBe('incomplete');
    expect(incompleteFirst.status).toBe('inconclusive');
    expect(incompleteFirst.inconclusive[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'incomplete_first_delta',
    });

    const incompleteSecond = compareSupplyManifestSourceRoundtrips(
      makeStep(firstBinding, firstChanges, true),
      makeStep(secondBinding, [], false),
    );
    expect(incompleteSecond.completeness).toBe('incomplete');
    expect(incompleteSecond.status).toBe('inconclusive');
    expect(incompleteSecond.inconclusive[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'incomplete_second_delta',
      finalSource: null,
    });

    const incompleteBoth = compareSupplyManifestSourceRoundtrips(
      makeStep(firstBinding, firstChanges, false),
      makeStep(secondBinding, [], false),
    );
    expect(incompleteBoth.completeness).toBe('incomplete');
    expect(incompleteBoth.status).toBe('inconclusive');
    expect(incompleteBoth.inconclusive[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'incomplete_both_deltas',
      finalSource: null,
    });
  });

  it('treats unexplained intermediate sources conservatively', () => {
    const first = makeStep(
      firstBinding,
      makeSwitch(firstBinding, 'https://a.example/', 'https://b.example/'),
    );
    const second = makeStep(
      secondBinding,
      makeSwitch(secondBinding, 'https://unexpected.example/', 'https://a.example/'),
    );

    const report = compareSupplyManifestSourceRoundtrips(first, second);

    expect(report.status).toBe('inconclusive');
    expect(report.restored).toEqual([]);
    expect(report.inconclusive).toEqual([
      expect.objectContaining({
        status: 'inconclusive',
        reason: 'unexplained_intermediate_source',
        initialSource: 'https://a.example/',
        intermediateSource: 'https://b.example/',
        finalSource: 'https://a.example/',
        firstChanged: true,
        secondChanged: true,
      }),
    ]);
  });

  it('treats partial follow-up changes conservatively', () => {
    const first = makeStep(
      firstBinding,
      makeSwitch(firstBinding, 'https://a.example/', 'https://b.example/'),
    );
    const second = makeStep(secondBinding, [
      makeChange(secondBinding, { action: 'removed', source: 'https://b.example/' }),
    ]);

    const report = compareSupplyManifestSourceRoundtrips(first, second);

    expect(report.status).toBe('inconclusive');
    expect(report.inconclusive[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'partial_followup_change',
      finalSource: null,
      firstChanged: true,
      secondChanged: true,
    });
  });

  it('treats simultaneous competing versions in the follow-up delta conservatively', () => {
    const first = makeStep(
      firstBinding,
      makeSwitch(firstBinding, 'https://a.example/', 'https://b.example/', { version: '1.3.0' }),
    );
    const second = makeStep(secondBinding, [
      makeChange(secondBinding, {
        action: 'removed',
        version: '1.3.0',
        source: 'https://b.example/',
      }),
      makeChange(secondBinding, {
        action: 'added',
        version: '2.0.0',
        source: 'https://a.example/',
      }),
    ]);

    const report = compareSupplyManifestSourceRoundtrips(first, second);

    expect(report.status).toBe('inconclusive');
    expect(report.restored).toEqual([]);
    expect(report.inconclusive[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'competing_version_change',
      version: '1.3.0',
      finalSource: 'https://a.example/',
    });
  });

  it('ignores non-source-switch version upgrades and no-op first deltas, and preserves retained on no-op second delta', () => {
    const first = makeStep(firstBinding, [
      makeChange(firstBinding, {
        packageName: 'upgraded-pkg',
        action: 'removed',
        version: '1.0.0',
        source: 'https://a.example/',
      }),
      makeChange(firstBinding, {
        packageName: 'upgraded-pkg',
        action: 'added',
        version: '2.0.0',
        source: 'https://b.example/',
      }),
      ...makeSwitch(firstBinding, 'https://a.example/', 'https://a.example/', {
        packageName: 'noop-first',
      }),
      ...makeSwitch(firstBinding, 'https://a.example/', 'https://b.example/', {
        packageName: 'noop-second',
      }),
    ]);
    const second = makeStep(secondBinding, [
      ...makeSwitch(secondBinding, 'https://b.example/', 'https://b.example/', {
        packageName: 'noop-second',
      }),
    ]);

    const report = compareSupplyManifestSourceRoundtrips(first, second);

    expect(report.status).toBe('complete');
    expect(report.entries).toHaveLength(1);
    expect(report.retained[0]).toMatchObject({
      packageName: 'noop-second',
      status: 'retained',
      reason: 'no_followup_change',
      firstChanged: true,
      secondChanged: false,
    });
  });

  it('deduplicates exact duplicate records and orders output stably regardless of input order', () => {
    const aChanges = makeSwitch(firstBinding, 'https://a.example/', 'https://b.example/', {
      packageName: 'alpha',
      manifest: 'packages/a/package-lock.json',
    });
    const bChanges = makeSwitch(firstBinding, 'https://a.example/', 'https://b.example/', {
      packageName: 'beta',
      manifest: 'packages/b/package-lock.json',
    });

    const ordered = compareSupplyManifestSourceRoundtrips(
      makeStep(firstBinding, [...aChanges, ...aChanges, ...bChanges]),
      makeStep(secondBinding, []),
    );
    const reversed = compareSupplyManifestSourceRoundtrips(
      makeStep(firstBinding, [...bChanges, ...aChanges].reverse()),
      makeStep(secondBinding, []),
    );

    expect(ordered).toEqual(reversed);
    expect(ordered.entries.map((e) => e.packageName)).toEqual(['alpha', 'beta']);
  });

  it('rejects missing intermediate commit and repository mismatch', () => {
    const first = makeStep(firstBinding, []);
    const gappedSecond = makeStep({ repository: 'acme/service', baseSha: sha3, headSha: sha4 }, []);
    expect(() => compareSupplyManifestSourceRoundtrips(first, gappedSecond)).toThrow(
      SupplyManifestSourceRoundtripError,
    );
    expect(() => compareSupplyManifestSourceRoundtrips(first, gappedSecond)).toThrow(
      'consecutive chain mismatch',
    );

    const otherRepoSecond = makeStep(
      { repository: 'other/service', baseSha: sha2, headSha: sha3 },
      [],
    );
    expect(() => compareSupplyManifestSourceRoundtrips(first, otherRepoSecond)).toThrow(
      'repository mismatch',
    );
  });

  it('rejects invalid input bindings and conflicting duplicate records via normalizeDependencyReviewDelta', () => {
    const staleSecond = makeStep(secondBinding, [], true, { ...secondBinding, headSha: sha4 });
    expect(() =>
      compareSupplyManifestSourceRoundtrips(makeStep(firstBinding, []), staleSecond),
    ).toThrow('invalid dependency review input');

    const conflicting = makeStep(firstBinding, [
      makeChange(firstBinding, { action: 'added', source: 'https://a.example/' }),
      makeChange(firstBinding, { action: 'added', source: 'https://b.example/' }),
    ]);
    expect(() =>
      compareSupplyManifestSourceRoundtrips(conflicting, makeStep(secondBinding, [])),
    ).toThrow('invalid dependency review input');
  });
});
