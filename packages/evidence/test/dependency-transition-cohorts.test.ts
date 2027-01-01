import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type {
  DependencyReviewBinding,
  DependencyReviewChange,
  DependencyReviewInput,
} from '../src/dependency-review-delta.js';
import {
  buildDependencyTransitionCohorts,
  DEPENDENCY_TRANSITION_COHORT_LIMITS,
  DEPENDENCY_TRANSITION_COHORTS_VERSION,
  type DependencyTransitionCohort,
} from '../src/dependency-transition-cohorts.js';

const binding: DependencyReviewBinding = {
  repository: 'acme/service',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
};

const change = (
  manifest: string,
  overrides: Partial<DependencyReviewChange> = {},
): DependencyReviewChange => ({
  ...binding,
  ecosystem: 'npm',
  packageName: '@acme/widget',
  manifest,
  action: 'added',
  version: '2.0.0',
  source: 'dependency-review',
  ...overrides,
});

const transition = (
  manifest: string,
  from: { version: string; source?: string },
  to: { version: string; source?: string },
  shared: Partial<Pick<DependencyReviewChange, 'ecosystem' | 'packageName'>> = {},
): readonly DependencyReviewChange[] => [
  change(manifest, {
    ...shared,
    action: 'removed',
    version: from.version,
    source: from.source ?? 'dependency-review',
  }),
  change(manifest, {
    ...shared,
    action: 'added',
    version: to.version,
    source: to.source ?? 'dependency-review',
  }),
];

const input = (
  changes: readonly DependencyReviewChange[],
  complete = true,
): DependencyReviewInput => ({
  binding,
  complete,
  changes,
});

describe('dependency transition cohorts', () => {
  it('identifies divergent upgrades from a common origin with sorted manifest witnesses', () => {
    const result = buildDependencyTransitionCohorts(
      binding,
      input([
        ...transition(
          'services/worker/package-lock.json',
          { version: '1.0.0' },
          { version: '2.1.0' },
        ),
        ...transition('apps/web/package-lock.json', { version: '1.0.0' }, { version: '2.1.0' }),
        ...transition('services/api/package-lock.json', { version: '1.0.0' }, { version: '2.0.0' }),
      ]),
    );

    expect(result).toMatchObject({
      analyzerVersion: DEPENDENCY_TRANSITION_COHORTS_VERSION,
      evidenceLevel: 'static_tool',
      binding,
      completeness: 'complete',
      status: 'complete',
      unpairedChanges: [],
      summary: {
        normalizedChangeCount: 6,
        pairedTransitionCount: 3,
        unpairedChangeCount: 0,
        cohortCount: 1,
        splitCount: 1,
      },
    });
    expect(result.splits).toEqual([
      {
        ecosystem: 'npm',
        packageName: '@acme/widget',
        origin: { version: '1.0.0', source: 'dependency-review' },
        destinations: [
          {
            version: '2.0.0',
            source: 'dependency-review',
            manifests: ['services/api/package-lock.json'],
          },
          {
            version: '2.1.0',
            source: 'dependency-review',
            manifests: ['apps/web/package-lock.json', 'services/worker/package-lock.json'],
          },
        ],
        divergent: true,
        manifestCount: 3,
      },
    ]);
    expect(result.cohorts).toEqual(result.splits);

    for (const item of [
      result,
      result.binding,
      result.cohorts,
      result.cohorts[0],
      result.cohorts[0]?.origin,
      result.cohorts[0]?.destinations,
      result.cohorts[0]?.destinations[0],
      result.cohorts[0]?.destinations[0]?.manifests,
      result.splits,
      result.unpairedChanges,
      result.summary,
      result.disclaimers,
    ]) {
      expect(Object.isFrozen(item)).toBe(true);
    }
  });

  it('keeps uniform upgrades and simultaneous uniform source+version migrations non-divergent', () => {
    const result = buildDependencyTransitionCohorts(
      binding,
      input([
        ...transition('z/package-lock.json', { version: '1.0.0' }, { version: '2.0.0' }),
        ...transition('a/package-lock.json', { version: '1.0.0' }, { version: '2.0.0' }),
        ...transition(
          'services/a/requirements.txt',
          { version: '3.0.0', source: 'pypi' },
          { version: '3.1.0', source: 'wheelhouse' },
          { ecosystem: 'PyPI', packageName: 'httpx' },
        ),
        ...transition(
          'services/b/requirements.txt',
          { version: '3.0.0', source: 'pypi' },
          { version: '3.1.0', source: 'wheelhouse' },
          { ecosystem: 'PyPI', packageName: 'httpx' },
        ),
      ]),
    );

    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.splits).toEqual([]);
    expect(result.cohorts).toEqual([
      {
        ecosystem: 'PyPI',
        packageName: 'httpx',
        origin: { version: '3.0.0', source: 'pypi' },
        destinations: [
          {
            version: '3.1.0',
            source: 'wheelhouse',
            manifests: ['services/a/requirements.txt', 'services/b/requirements.txt'],
          },
        ],
        divergent: false,
        manifestCount: 2,
      },
      {
        ecosystem: 'npm',
        packageName: '@acme/widget',
        origin: { version: '1.0.0', source: 'dependency-review' },
        destinations: [
          {
            version: '2.0.0',
            source: 'dependency-review',
            manifests: ['a/package-lock.json', 'z/package-lock.json'],
          },
        ],
        divergent: false,
        manifestCount: 2,
      },
    ]);
  });

  it('partitions common origins by simultaneous source and version changes', () => {
    const result = buildDependencyTransitionCohorts(
      binding,
      input([
        ...transition(
          'apps/a/package-lock.json',
          { version: '1.0.0', source: 'npm-public' },
          { version: '2.0.0', source: 'npm-public' },
        ),
        ...transition(
          'apps/b/package-lock.json',
          { version: '1.0.0', source: 'npm-public' },
          { version: '2.0.0', source: 'internal-mirror' },
        ),
        ...transition(
          'apps/c/package-lock.json',
          { version: '1.0.0', source: 'npm-public' },
          { version: '2.1.0', source: 'internal-mirror' },
        ),
      ]),
    );

    expect(result.splits).toEqual([
      {
        ecosystem: 'npm',
        packageName: '@acme/widget',
        origin: { version: '1.0.0', source: 'npm-public' },
        destinations: [
          {
            version: '2.0.0',
            source: 'internal-mirror',
            manifests: ['apps/b/package-lock.json'],
          },
          {
            version: '2.0.0',
            source: 'npm-public',
            manifests: ['apps/a/package-lock.json'],
          },
          {
            version: '2.1.0',
            source: 'internal-mirror',
            manifests: ['apps/c/package-lock.json'],
          },
        ],
        divergent: true,
        manifestCount: 3,
      },
    ]);
  });

  it('keeps unrelated origins, scoped package identities, and ecosystems separate even when destinations match', () => {
    const result = buildDependencyTransitionCohorts(
      binding,
      input([
        ...transition(
          'a/package-lock.json',
          { version: '1.0.0', source: 'lockfile' },
          { version: '3.0.0', source: 'lockfile' },
        ),
        ...transition(
          'b/package-lock.json',
          { version: '2.0.0', source: 'lockfile' },
          { version: '3.0.0', source: 'lockfile' },
        ),
        ...transition(
          'c/package-lock.json',
          { version: '1.0.0', source: 'mirror' },
          { version: '3.0.0', source: 'lockfile' },
        ),
        ...transition(
          'd/package-lock.json',
          { version: '1.0.0', source: 'lockfile' },
          { version: '4.0.0', source: 'lockfile' },
          { packageName: 'widget' },
        ),
        ...transition(
          'e/package-lock.json',
          { version: '1.0.0', source: 'lockfile' },
          { version: '5.0.0', source: 'lockfile' },
          { packageName: '@other/widget' },
        ),
        ...transition(
          'f/Cargo.lock',
          { version: '1.0.0', source: 'lockfile' },
          { version: '6.0.0', source: 'lockfile' },
          { ecosystem: 'Cargo' },
        ),
      ]),
    );

    expect(result.splits).toEqual([]);
    expect(result.cohorts).toHaveLength(6);
    expect(result.cohorts.every((cohort) => !cohort.divergent && cohort.manifestCount === 1)).toBe(
      true,
    );
  });

  it('collapses duplicate observations and stays deterministic under permutation', () => {
    const entries = [
      ...transition('z/package-lock.json', { version: '1.0.0' }, { version: '2.0.0' }),
      ...transition('a/package-lock.json', { version: '1.0.0' }, { version: '2.0.0' }),
      ...transition('m/package-lock.json', { version: '1.0.0' }, { version: '2.5.0' }),
      change('z/package-lock.json', { action: 'removed', version: '1.0.0' }),
      change('z/package-lock.json', { action: 'added', version: '2.0.0' }),
    ];

    const baseline = buildDependencyTransitionCohorts(binding, input(entries));
    expect(buildDependencyTransitionCohorts(binding, input([...entries].reverse()))).toEqual(
      baseline,
    );
    expect(baseline.summary.normalizedChangeCount).toBe(6);
    expect(baseline.summary.pairedTransitionCount).toBe(3);
    expect(baseline.splits[0]?.destinations[0]?.manifests).toEqual([
      'a/package-lock.json',
      'z/package-lock.json',
    ]);
  });

  it('never pairs removals and additions across different manifests and records unpaired changes', () => {
    const result = buildDependencyTransitionCohorts(
      binding,
      input([
        change('apps/a/package-lock.json', { action: 'removed', version: '1.0.0' }),
        change('apps/b/package-lock.json', { action: 'added', version: '2.0.0' }),
        change('apps/c/package-lock.json', { action: 'added', version: '3.0.0' }),
      ]),
    );

    expect(result.cohorts).toEqual([]);
    expect(result.splits).toEqual([]);
    expect(result.summary).toEqual({
      normalizedChangeCount: 3,
      pairedTransitionCount: 0,
      unpairedChangeCount: 3,
      cohortCount: 0,
      splitCount: 0,
    });
    expect(
      result.unpairedChanges.map((entry) => [entry.manifest, entry.action, entry.version]),
    ).toEqual([
      ['apps/a/package-lock.json', 'removed', '1.0.0'],
      ['apps/b/package-lock.json', 'added', '2.0.0'],
      ['apps/c/package-lock.json', 'added', '3.0.0'],
    ]);
  });

  it('compares exact version strings in UTF-16 order without inferring version ordering or risk', () => {
    const result = buildDependencyTransitionCohorts(
      binding,
      input([
        ...transition('a/package-lock.json', { version: '2.0.0' }, { version: '10.0.0' }),
        ...transition('b/package-lock.json', { version: '2.0.0' }, { version: '9.0.0' }),
        ...transition('c/package-lock.json', { version: '2.0.0' }, { version: '1.0.0' }),
      ]),
    );

    expect(result.splits[0]?.destinations.map((destination) => destination.version)).toEqual([
      '1.0.0',
      '10.0.0',
      '9.0.0',
    ]);
    expect(result.disclaimers.join(' ')).toContain('without inferring version ordering');
  });

  it('marks partial observations inconclusive while retaining static_tool provenance', () => {
    const partial = buildDependencyTransitionCohorts(
      binding,
      input(
        [
          ...transition('apps/b/package-lock.json', { version: '1.0.0' }, { version: '2.1.0' }),
          ...transition('apps/a/package-lock.json', { version: '1.0.0' }, { version: '2.0.0' }),
          change('apps/c/package-lock.json', { action: 'removed', version: '1.0.0' }),
        ],
        false,
      ),
    );

    expect(partial.status).toBe('inconclusive');
    expect(partial.completeness).toBe('incomplete');
    expect(partial.evidenceLevel).toBe('static_tool');
    expect(partial.splits).toHaveLength(1);
    expect(partial.unpairedChanges).toHaveLength(1);

    const incompleteEmpty = buildDependencyTransitionCohorts(binding, input([], false));
    expect(incompleteEmpty).toMatchObject({
      status: 'inconclusive',
      completeness: 'incomplete',
      evidenceLevel: 'static_tool',
      cohorts: [],
      splits: [],
      unpairedChanges: [],
    });

    const completeEmpty = buildDependencyTransitionCohorts(binding, input([], true));
    expect(completeEmpty).toMatchObject({
      status: 'complete',
      completeness: 'complete',
      evidenceLevel: 'static_tool',
      cohorts: [],
      splits: [],
      unpairedChanges: [],
    });
  });

  it('rejects conflicting records, foreign bindings, malformed inputs, and only emits trusted binding fields', () => {
    const trustedWithExtra = { ...binding, extra: 'ignored' } as DependencyReviewBinding;
    expect(buildDependencyTransitionCohorts(trustedWithExtra, input([])).binding).toEqual(binding);

    for (const invalid of [
      null,
      {},
      { ...input([]), complete: 'true' },
      { ...input([]), changes: {} },
      input(new Array<DependencyReviewChange>(1)),
      { ...input([]), binding: { ...binding, headSha: 'c'.repeat(40) } },
      input([change('apps/a/package-lock.json', { baseSha: 'c'.repeat(40) })]),
      input([change('apps/a/package-lock.json', { repository: 'other/service' })]),
      input([change('../escape/package-lock.json')]),
      input([change('/abs/package-lock.json')]),
      input([change('apps/a/package-lock.json', { packageName: 'bad name' })]),
      input([
        change('apps/a/package-lock.json', { action: 'added', version: '2.0.0' }),
        change('apps/a/package-lock.json', { action: 'added', version: '2.1.0' }),
      ]),
      input(
        [
          change('apps/a/package-lock.json', { action: 'removed', version: '1.0.0', source: 'a' }),
          change('apps/a/package-lock.json', { action: 'removed', version: '1.0.0', source: 'b' }),
        ],
        false,
      ),
    ]) {
      expect(() =>
        buildDependencyTransitionCohorts(binding, invalid as DependencyReviewInput),
      ).toThrow('invalid dependency review input');
    }
  });

  it('enforces exact record and field bounds before deduplication', () => {
    expect(DEPENDENCY_TRANSITION_COHORT_LIMITS).toEqual({
      maxRecords: 10_000,
      maxTransitions: 5_000,
      maxCohorts: 5_000,
      maxSplits: 2_500,
    });

    const maxBinding: DependencyReviewBinding = {
      ...binding,
      repository: 'a/' + 'r'.repeat(254),
    };
    const maxManifest = 'm'.repeat(1024);
    const maxFields = {
      ecosystem: 'e'.repeat(64),
      packageName: 'p'.repeat(512),
      version: 'v'.repeat(256),
      source: 's'.repeat(512),
    };
    const maxRow: DependencyReviewChange = {
      ...maxBinding,
      ...maxFields,
      manifest: maxManifest,
      action: 'added',
    };
    const accepted = buildDependencyTransitionCohorts(maxBinding, {
      binding: maxBinding,
      complete: true,
      changes: [maxRow],
    });
    expect(accepted.unpairedChanges).toHaveLength(1);

    for (const [field, value] of Object.entries({ ...maxFields, manifest: maxManifest })) {
      expect(() =>
        buildDependencyTransitionCohorts(maxBinding, {
          binding: maxBinding,
          complete: true,
          changes: [{ ...maxRow, [field]: value + 'x' }],
        }),
      ).toThrow('invalid dependency review input');
    }

    const exactLimit = Array<DependencyReviewChange>(10_000).fill(
      change('apps/a/package-lock.json'),
    );
    expect(
      buildDependencyTransitionCohorts(binding, input(exactLimit)).summary.normalizedChangeCount,
    ).toBe(1);
    expect(() =>
      buildDependencyTransitionCohorts(
        binding,
        input([...exactLimit, change('apps/a/package-lock.json')]),
      ),
    ).toThrow('invalid dependency review input');
  });
});

interface CorpusSplitWitness {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly origin: {
    readonly version: string;
    readonly source: string;
  };
  readonly destinations: readonly {
    readonly version: string;
    readonly source: string;
    readonly manifests: readonly string[];
  }[];
}

interface CorpusChange {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly manifest: string;
  readonly action: 'added' | 'removed';
  readonly version: string;
  readonly source: string;
}

type CorpusCase =
  | {
      readonly id: string;
      readonly kind: 'defect' | 'clean';
      readonly binding: DependencyReviewBinding;
      readonly complete: true;
      readonly changes: readonly CorpusChange[];
      readonly expectedSplits: readonly CorpusSplitWitness[];
    }
  | {
      readonly id: string;
      readonly kind: 'unknown';
      readonly binding: DependencyReviewBinding;
      readonly complete: false;
      readonly changes: readonly CorpusChange[];
      readonly unknownReason: string;
      readonly expectedPartialSplits: readonly CorpusSplitWitness[];
    };

interface Corpus {
  readonly version: number;
  readonly cases: readonly CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/dependency-transition-cohorts-v1/corpus.json',
    import.meta.url,
  ),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

function splitWitnessKey(caseId: string, split: CorpusSplitWitness): string {
  return JSON.stringify([
    caseId,
    split.ecosystem,
    split.packageName,
    split.origin.version,
    split.origin.source,
    split.destinations.map((destination) => [
      destination.version,
      destination.source,
      [...destination.manifests],
    ]),
  ]);
}

function toWitness(cohort: DependencyTransitionCohort): CorpusSplitWitness {
  return {
    ecosystem: cohort.ecosystem,
    packageName: cohort.packageName,
    origin: {
      version: cohort.origin.version,
      source: cohort.origin.source,
    },
    destinations: cohort.destinations.map((destination) => ({
      version: destination.version,
      source: destination.source,
      manifests: [...destination.manifests],
    })),
  };
}

function scoreWitnesses(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const observed of actual) {
    const index = unmatched.indexOf(observed);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives += 1;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

function replayCorpus(cases: readonly CorpusCase[]) {
  if (cases.length === 0) throw new Error('empty corpus');
  const ids = cases.map((item) => item.id);
  if (new Set(ids).size !== ids.length) throw new Error('duplicate corpus case id');

  const expected: string[] = [];
  const actual: string[] = [];
  let defectCases = 0;
  let cleanCases = 0;
  let unknownCases = 0;

  for (const item of cases) {
    const reviewInput: DependencyReviewInput = {
      binding: item.binding,
      complete: item.complete,
      changes: item.changes.map((entry) => ({ ...item.binding, ...entry })),
    };
    const result = buildDependencyTransitionCohorts(item.binding, reviewInput);
    expect(result.evidenceLevel, item.id).toBe('static_tool');

    if (item.kind === 'unknown') {
      unknownCases += 1;
      expect(result.status, item.id).toBe('inconclusive');
      expect(result.completeness, item.id).toBe('incomplete');
      expect(
        result.splits.map((split) => splitWitnessKey(item.id, toWitness(split))),
        item.id,
      ).toEqual(item.expectedPartialSplits.map((split) => splitWitnessKey(item.id, split)));
      continue;
    }

    expect(result.status, item.id).toBe('complete');
    expect(result.completeness, item.id).toBe('complete');
    if (item.kind === 'defect') defectCases += 1;
    else cleanCases += 1;

    expected.push(...item.expectedSplits.map((split) => splitWitnessKey(item.id, split)));
    actual.push(...result.splits.map((split) => splitWitnessKey(item.id, toWitness(split))));
  }

  return {
    score: scoreWitnesses(expected, actual),
    defectCases,
    cleanCases,
    unknownCases,
  };
}

describe('dependency transition cohorts corpus v1 replay', () => {
  it('scores precision and recall by exact witness while keeping unknowns separate', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(
      [
        'convergent-unrelated-origins-clean',
        'divergent-scoped-upgrade-with-duplicates',
        'incomplete-page-observed-split',
        'incomplete-page-partial-upgrade',
        'separated-unrelated-origins-with-one-split',
        'simultaneous-source-and-version-divergence',
        'uniform-upgrade-clean',
        'unpaired-changes-and-distinct-ecosystems-clean',
      ].sort(),
    );

    const replay = replayCorpus(corpus.cases);
    expect(replay).toEqual({
      score: {
        truePositives: 3,
        falsePositives: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      },
      defectCases: 3,
      cleanCases: 3,
      unknownCases: 2,
    });

    const reversed = corpus.cases.map((item) => ({
      ...item,
      changes: [...item.changes].reverse(),
    }));
    expect(replayCorpus(reversed)).toEqual(replay);

    console.info('Dependency transition cohorts corpus local score', {
      ...replay.score,
      defectCases: replay.defectCases,
      cleanCases: replay.cleanCases,
      unknownCases: replay.unknownCases,
    });
  });

  it('catches corrupted witnesses and clean/defect label mismatches in exact-witness scoring', () => {
    const corruptedManifest = structuredClone(corpus.cases) as CorpusCase[];
    const defect = corruptedManifest.find(
      (item): item is Extract<CorpusCase, { kind: 'defect' | 'clean' }> =>
        item.id === 'divergent-scoped-upgrade-with-duplicates',
    )!;
    (defect.expectedSplits[0]!.destinations[1]!.manifests as string[])[0] =
      'apps/wrong/package-lock.json';
    expect(replayCorpus(corruptedManifest).score).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });

    const extraCleanLabel = structuredClone(corpus.cases) as CorpusCase[];
    const clean = extraCleanLabel.find(
      (item): item is Extract<CorpusCase, { kind: 'defect' | 'clean' }> =>
        item.id === 'uniform-upgrade-clean',
    )!;
    (clean.expectedSplits as CorpusSplitWitness[]).push({
      ecosystem: 'npm',
      packageName: '@acme/logger',
      origin: { version: '1.0.0', source: 'lockfile' },
      destinations: [
        { version: '1.2.0', source: 'lockfile', manifests: ['apps/admin/package-lock.json'] },
      ],
    });
    expect(replayCorpus(extraCleanLabel).score).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 3 / 4,
    });
  });
});
