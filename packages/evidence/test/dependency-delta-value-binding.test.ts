import { describe, expect, it } from 'vitest';
import {
  DEPENDENCY_REVIEW_DELTA_VERSION,
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewChange,
  type DependencyReviewInput,
} from '../src/dependency-review-delta.js';

const baseBinding: DependencyReviewBinding = {
  repository: 'acme/service',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
};

const makeChange = (overrides: Partial<DependencyReviewChange> = {}): DependencyReviewChange => ({
  ...baseBinding,
  packageName: 'left-pad',
  ecosystem: 'npm',
  manifest: 'packages/app/package-lock.json',
  action: 'added',
  version: '2.0.0',
  source: 'dependency-review',
  ...overrides,
});

const makeInput = (
  changes: readonly DependencyReviewChange[],
  complete = true,
  binding: DependencyReviewBinding = baseBinding,
): DependencyReviewInput => ({
  binding,
  complete,
  changes,
});

function withFlippingGetter<T extends object, K extends keyof T>(
  target: T,
  key: K,
  values: readonly unknown[],
): { object: T; reads: () => number } {
  let count = 0;
  const descriptor: PropertyDescriptor = {
    enumerable: true,
    configurable: true,
    get() {
      const value = values[Math.min(count, values.length - 1)];
      count += 1;
      return value;
    },
  };
  const clone = Object.create(Object.getPrototypeOf(target)) as T;
  Object.defineProperties(clone, Object.getOwnPropertyDescriptors(target));
  Object.defineProperty(clone, key, descriptor);
  return { object: clone, reads: () => count };
}

function assertDeeplyFrozen(result: ReturnType<typeof normalizeDependencyReviewDelta>): void {
  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(result.binding)).toBe(true);
  expect(Object.isFrozen(result.changes)).toBe(true);
  for (const item of result.changes) {
    expect(Object.isFrozen(item)).toBe(true);
  }
}

describe('dependency review delta value binding', () => {
  it('regression: drops extra fields from trusted binding instead of spreading them', () => {
    const trustedWithExtras = {
      ...baseBinding,
      token: 'should-not-leak',
      callerNote: 'internal-only',
      nested: { env: 'prod' },
    } as DependencyReviewBinding;

    const result = normalizeDependencyReviewDelta(trustedWithExtras, makeInput([makeChange()]));

    expect(Object.keys(result).sort()).toEqual([
      'binding',
      'changes',
      'complete',
      'validatorVersion',
    ]);
    expect(Object.keys(result.binding).sort()).toEqual(['baseSha', 'headSha', 'repository']);
    expect(result.binding).toEqual(baseBinding);
    expect(result.binding).not.toHaveProperty('token');
    expect(result.binding).not.toHaveProperty('callerNote');
    expect(result.binding).not.toHaveProperty('nested');
    assertDeeplyFrozen(result);
  });

  it('regression: snapshots change fields once so getters changing after validation cannot alter output', () => {
    const flippingPackage = withFlippingGetter(makeChange(), 'packageName', [
      'left-pad',
      'evil pkg with spaces',
    ]);
    const flippingVersion = withFlippingGetter(flippingPackage.object, 'version', [
      '2.0.0',
      '9.9.9-tampered',
    ]);
    const flippingSource = withFlippingGetter(flippingVersion.object, 'source', [
      'dependency-review',
      'tampered-source',
    ]);
    const flippingManifest = withFlippingGetter(flippingSource.object, 'manifest', [
      'packages/app/package-lock.json',
      '../secret/package-lock.json',
    ]);
    const flippingAction = withFlippingGetter(flippingManifest.object, 'action', [
      'added',
      'removed',
    ]);
    const flippingEcosystem = withFlippingGetter(flippingAction.object, 'ecosystem', [
      'npm',
      '123-invalid',
    ]);

    const result = normalizeDependencyReviewDelta(
      baseBinding,
      makeInput([flippingEcosystem.object]),
    );

    expect(result.changes).toEqual([
      {
        packageName: 'left-pad',
        ecosystem: 'npm',
        manifest: 'packages/app/package-lock.json',
        action: 'added',
        version: '2.0.0',
        source: 'dependency-review',
      },
    ]);
    expect(flippingPackage.reads()).toBe(1);
    expect(flippingVersion.reads()).toBe(1);
    expect(flippingSource.reads()).toBe(1);
    expect(flippingManifest.reads()).toBe(1);
    expect(flippingAction.reads()).toBe(1);
    expect(flippingEcosystem.reads()).toBe(1);
    assertDeeplyFrozen(result);
  });

  it('snapshots binding and input envelope properties once each', () => {
    const trustedRepo = withFlippingGetter(baseBinding, 'repository', [
      'acme/service',
      'evil/service',
    ]);
    const trustedBase = withFlippingGetter(trustedRepo.object, 'baseSha', [
      'a'.repeat(40),
      'c'.repeat(40),
    ]);
    const trustedHead = withFlippingGetter(trustedBase.object, 'headSha', [
      'b'.repeat(40),
      'd'.repeat(40),
    ]);

    const envelopeBindingRepo = withFlippingGetter(baseBinding, 'repository', [
      'acme/service',
      'other/service',
    ]);
    const envelopeBindingBase = withFlippingGetter(envelopeBindingRepo.object, 'baseSha', [
      'a'.repeat(40),
      'e'.repeat(40),
    ]);
    const envelopeBindingHead = withFlippingGetter(envelopeBindingBase.object, 'headSha', [
      'b'.repeat(40),
      'f'.repeat(40),
    ]);

    const rawInput = makeInput([makeChange()], true, envelopeBindingHead.object);
    const inputBinding = withFlippingGetter(rawInput, 'binding', [
      envelopeBindingHead.object,
      { repository: 'other/repo', baseSha: '0'.repeat(40), headSha: '1'.repeat(40) },
    ]);
    const inputComplete = withFlippingGetter(inputBinding.object, 'complete', [true, false]);
    const inputChanges = withFlippingGetter(inputComplete.object, 'changes', [[makeChange()], []]);

    const result = normalizeDependencyReviewDelta(trustedHead.object, inputChanges.object);

    expect(result.validatorVersion).toBe(DEPENDENCY_REVIEW_DELTA_VERSION);
    expect(result.binding).toEqual(baseBinding);
    expect(result.complete).toBe(true);
    expect(result.changes).toHaveLength(1);
    expect(trustedRepo.reads()).toBe(1);
    expect(trustedBase.reads()).toBe(1);
    expect(trustedHead.reads()).toBe(1);
    expect(envelopeBindingRepo.reads()).toBe(1);
    expect(envelopeBindingBase.reads()).toBe(1);
    expect(envelopeBindingHead.reads()).toBe(1);
    expect(inputBinding.reads()).toBe(1);
    expect(inputComplete.reads()).toBe(1);
    expect(inputChanges.reads()).toBe(1);
    assertDeeplyFrozen(result);
  });

  it('snapshots change binding fields once so later reads cannot smuggle mixed revisions', () => {
    const repo = withFlippingGetter(makeChange(), 'repository', ['acme/service', 'evil/repo']);
    const base = withFlippingGetter(repo.object, 'baseSha', ['a'.repeat(40), 'c'.repeat(40)]);
    const head = withFlippingGetter(base.object, 'headSha', ['b'.repeat(40), 'd'.repeat(40)]);

    const result = normalizeDependencyReviewDelta(baseBinding, makeInput([head.object]));

    expect(result.changes).toHaveLength(1);
    expect(repo.reads()).toBe(1);
    expect(base.reads()).toBe(1);
    expect(head.reads()).toBe(1);
    assertDeeplyFrozen(result);
  });

  type Scenario = {
    name: string;
    build: () => { trusted: DependencyReviewBinding; input: DependencyReviewInput };
    expectError?: true;
    expectedComplete?: boolean;
    expectedChanges?: readonly Omit<DependencyReviewChange, keyof DependencyReviewBinding>[];
  };

  const scenarios: readonly Scenario[] = [
    {
      name: 'repeated manifests and upgrade pair across workspaces',
      build: () => ({
        trusted: baseBinding,
        input: makeInput([
          makeChange({ manifest: 'apps/web/package-lock.json', action: 'added', version: '2.0.0' }),
          makeChange({
            manifest: 'packages/app/package-lock.json',
            action: 'added',
            version: '2.0.0',
          }),
          makeChange({
            manifest: 'packages/app/package-lock.json',
            action: 'removed',
            version: '1.0.0',
          }),
        ]),
      }),
      expectedComplete: true,
      expectedChanges: [
        {
          packageName: 'left-pad',
          ecosystem: 'npm',
          manifest: 'apps/web/package-lock.json',
          action: 'added',
          version: '2.0.0',
          source: 'dependency-review',
        },
        {
          packageName: 'left-pad',
          ecosystem: 'npm',
          manifest: 'packages/app/package-lock.json',
          action: 'added',
          version: '2.0.0',
          source: 'dependency-review',
        },
        {
          packageName: 'left-pad',
          ecosystem: 'npm',
          manifest: 'packages/app/package-lock.json',
          action: 'removed',
          version: '1.0.0',
          source: 'dependency-review',
        },
      ],
    },
    {
      name: 'identical duplicates collapse deterministically',
      build: () => ({
        trusted: baseBinding,
        input: makeInput([
          makeChange({ packageName: 'kleur', version: '4.1.5' }),
          makeChange({ packageName: 'left-pad', version: '2.0.0' }),
          makeChange({ packageName: 'kleur', version: '4.1.5' }),
        ]),
      }),
      expectedComplete: true,
      expectedChanges: [
        {
          packageName: 'kleur',
          ecosystem: 'npm',
          manifest: 'packages/app/package-lock.json',
          action: 'added',
          version: '4.1.5',
          source: 'dependency-review',
        },
        {
          packageName: 'left-pad',
          ecosystem: 'npm',
          manifest: 'packages/app/package-lock.json',
          action: 'added',
          version: '2.0.0',
          source: 'dependency-review',
        },
      ],
    },
    {
      name: 'mixed revision in a later change is rejected',
      build: () => ({
        trusted: baseBinding,
        input: makeInput([makeChange(), makeChange({ headSha: 'c'.repeat(40) })]),
      }),
      expectError: true,
    },
    {
      name: 'extra metadata on trusted, input, binding and change is dropped',
      build: () => {
        const trusted = { ...baseBinding, extraTrusted: 'x' } as DependencyReviewBinding;
        const envelopeBinding = {
          ...baseBinding,
          extraBinding: 'y',
        } as DependencyReviewBinding;
        const changeWithExtras = {
          ...makeChange(),
          advisoryId: 'GHSA-0000-0000-0000',
          severity: 'high',
          resolvedUrl: 'https://example.invalid/pkg',
        } as DependencyReviewChange;
        const rawInput = {
          binding: envelopeBinding,
          complete: false,
          changes: [changeWithExtras],
          extraInput: { note: 'ignored' },
        } as DependencyReviewInput;
        return { trusted, input: rawInput };
      },
      expectedComplete: false,
      expectedChanges: [
        {
          packageName: 'left-pad',
          ecosystem: 'npm',
          manifest: 'packages/app/package-lock.json',
          action: 'added',
          version: '2.0.0',
          source: 'dependency-review',
        },
      ],
    },
    {
      name: 'properties changing on repeated reads preserve the validated first-read snapshot',
      build: () => {
        const trusted = withFlippingGetter(baseBinding, 'headSha', [
          'b'.repeat(40),
          '9'.repeat(40),
        ]).object;
        const ch = withFlippingGetter(makeChange(), 'version', ['2.0.0', '0.0.1-evil']).object;
        return { trusted, input: makeInput([ch]) };
      },
      expectedComplete: true,
      expectedChanges: [
        {
          packageName: 'left-pad',
          ecosystem: 'npm',
          manifest: 'packages/app/package-lock.json',
          action: 'added',
          version: '2.0.0',
          source: 'dependency-review',
        },
      ],
    },
    {
      name: 'conflicting duplicate versions fail',
      build: () => ({
        trusted: baseBinding,
        input: makeInput([makeChange({ version: '2.0.0' }), makeChange({ version: '2.0.1' })]),
      }),
      expectError: true,
    },
    {
      name: 'conflicting duplicate sources fail',
      build: () => ({
        trusted: baseBinding,
        input: makeInput([
          makeChange({ source: 'dependency-review' }),
          makeChange({ source: 'lockfile-diff' }),
        ]),
      }),
      expectError: true,
    },
    {
      name: 'oversized change list fails',
      build: () => ({
        trusted: baseBinding,
        input: makeInput(Array(10_001).fill(makeChange())),
      }),
      expectError: true,
    },
    {
      name: 'complete empty change list stays distinct from incomplete empty list',
      build: () => ({
        trusted: baseBinding,
        input: makeInput([], true),
      }),
      expectedComplete: true,
      expectedChanges: [],
    },
  ];

  it.each(scenarios)('scenario: $name', (scenario) => {
    const { trusted, input } = scenario.build();
    if (scenario.expectError) {
      expect(() => normalizeDependencyReviewDelta(trusted, input)).toThrow(
        'invalid dependency review input',
      );
      return;
    }

    const result = normalizeDependencyReviewDelta(trusted, input);
    expect(result.validatorVersion).toBe(DEPENDENCY_REVIEW_DELTA_VERSION);
    expect(Object.keys(result).sort()).toEqual([
      'binding',
      'changes',
      'complete',
      'validatorVersion',
    ]);
    expect(Object.keys(result.binding).sort()).toEqual(['baseSha', 'headSha', 'repository']);
    expect(result.binding).toEqual(baseBinding);
    expect(result.complete).toBe(scenario.expectedComplete);
    expect(result.changes).toEqual(scenario.expectedChanges);
    for (const item of result.changes) {
      expect(Object.keys(item).sort()).toEqual([
        'action',
        'ecosystem',
        'manifest',
        'packageName',
        'source',
        'version',
      ]);
    }
    assertDeeplyFrozen(result);
  });

  it('rejects a mutating getter on the first read even if a later read would be valid', () => {
    const badFirst = withFlippingGetter(makeChange(), 'version', ['bad version', '2.0.0']);
    expect(() => normalizeDependencyReviewDelta(baseBinding, makeInput([badFirst.object]))).toThrow(
      'invalid dependency review input',
    );
    expect(badFirst.reads()).toBe(1);
  });
});
