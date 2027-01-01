import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BROWSER_FLAG_DEPENDENCY_VERSION,
  findBrowserFlagDependencies,
  type BrowserFlagDependencyEntry,
  type BrowserFlagDependencySnapshot,
} from '../src/browser-flag-dependency.js';
import { BROWSER_SUPPORT_CHECK_VERSION, type BrowserTarget } from '../src/browser-support-check.js';

type Label = Pick<BrowserFlagDependencyEntry, 'id' | 'feature' | 'target' | 'missingFlags'>;
type Occurrence = Label & { caseId: string };

type CorpusCase = {
  id: string;
  before: string;
  after: string;
  expected: {
    beforeTableRevision: string | null;
    afterTableRevision: string | null;
    newDependencies: Label[];
    satisfiedByEnabledFlags: BrowserTarget[];
    removedFlagDependencies: BrowserTarget[];
    indeterminate: BrowserTarget[];
  };
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  validatorVersion: string;
  checkVersion: string;
  snapshots: Record<string, BrowserFlagDependencySnapshot>;
  cases: CorpusCase[];
};

const usageIds = ['card', 'menu', 'tooltip'];
const fixture = new URL(
  '../../../fixtures/evaluation/browser-flag-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as Corpus;

function identity({ caseId, id, feature, target, missingFlags }: Occurrence) {
  return JSON.stringify([
    caseId,
    id,
    feature,
    target?.browser,
    target?.version,
    [...new Set(missingFlags)].sort(),
  ]);
}

function score(expected: Occurrence[], actual: Occurrence[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const entry of actual) {
    const index = remaining.indexOf(identity(entry));
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function replay({ id, before, after, expected }: CorpusCase) {
  const input = { before: corpus.snapshots[before]!, after: corpus.snapshots[after]! };
  const result = findBrowserFlagDependencies(structuredClone(input));
  return {
    input,
    result,
    labels: expected.newDependencies.map((label) => ({ ...label, caseId: id })),
    observed: result.newDependencies.map((entry) => ({ ...entry, caseId: id })),
  };
}

describe('PlatformScout browser flag corpus v1', () => {
  it('pins the case inventory and keeps positive support constant', () => {
    expect(corpus).toMatchObject({
      schemaVersion: 1,
      corpusId: 'browser-flag-corpus-v1',
      agentId: 'platformscout',
      validatorVersion: BROWSER_FLAG_DEPENDENCY_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
    });
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'corrected-head',
      'explicitly-enabled',
      'flag-removal',
      'introduced-flag',
      'missing-after-revision',
      'missing-before-revision',
      'two-required-flags',
    ]);
    for (const snapshot of Object.values(corpus.snapshots)) {
      expect(snapshot.complete).toBe(true);
      expect(snapshot.usages.map(({ id }) => id).sort()).toEqual(usageIds);
      for (const usage of snapshot.usages) expect(usage.feature).toBe('css.anchor');
      expect(snapshot.targets.map(({ browser, version }) => ({ browser, version }))).toEqual([
        { browser: 'northstar', version: '1' },
        { browser: 'northstar', version: '1.0' },
      ]);
      expect(snapshot.table?.entries).toHaveLength(2);
      for (const row of snapshot.table!.entries) {
        expect(row).toMatchObject({ feature: 'css.anchor', support: 'supported' });
      }
      expect(snapshot.expectedTableRevision).toBeDefined();
      if (snapshot.table!.revision !== undefined) {
        expect(snapshot.expectedTableRevision).toBe(snapshot.table!.revision);
      }
    }
  });

  it.each(corpus.cases)('$id preserves provenance, attribution and control outcomes', (entry) => {
    const { input, result, labels, observed } = replay(entry);
    const { expected } = entry;
    expect(result.provenance).toEqual({
      validatorVersion: corpus.validatorVersion,
      checkVersion: corpus.checkVersion,
      evidenceLevel: 'static_tool',
      beforeTableRevision: expected.beforeTableRevision,
      afterTableRevision: expected.afterTableRevision,
    });
    expect(score(labels, observed)).toEqual({
      truePositives: labels.length,
      falsePositives: 0,
      falseNegatives: 0,
      precision: labels.length ? 1 : null,
      recall: labels.length ? 1 : null,
    });
    expect(result.changedFlags).toEqual([]);
    expect(result.unchangedDependencies).toEqual([]);
    // Each control target applies to all three usages of the shared feature.
    for (const bucket of [
      'satisfiedByEnabledFlags',
      'removedFlagDependencies',
      'indeterminate',
    ] as const) {
      expect(result[bucket].map(({ id, target }) => ({ id, target }))).toEqual(
        usageIds.flatMap((id) => expected[bucket].map((target) => ({ id, target }))),
      );
    }

    for (const item of [
      ...result.newDependencies,
      ...result.satisfiedByEnabledFlags,
      ...result.removedFlagDependencies,
      ...result.indeterminate,
    ]) {
      expect(item.matchStatus).toBe('matched');
      expect(item.feature).toBe('css.anchor');
      expect(item.beforeSource).toEqual(
        input.before.usages.find(({ id }) => id === item.id)!.source,
      );
      expect(item.source).toEqual(input.after.usages.find(({ id }) => id === item.id)!.source);
    }
    for (const item of result.newDependencies) {
      const required =
        entry.id === 'two-required-flags' ? ['anchor-layout', 'anchor-scroll'] : ['anchor-layout'];
      expect(item).toMatchObject({
        beforeState: 'unconditional',
        afterState: 'flag-gated',
        beforeSupport: 'supported',
        afterSupport: 'supported',
        reason: 'support-flags',
        requiredFlags: required,
        addedFlags: required,
        enabledFlags: item.target?.version === '1.0' ? ['anchor-layout'] : [],
      });
    }
    for (const item of result.satisfiedByEnabledFlags) {
      expect(item).toMatchObject({
        afterState: 'flag-enabled',
        requiredFlags: ['anchor-layout'],
        enabledFlags: ['anchor-layout'],
        missingFlags: [],
      });
    }
    for (const item of result.removedFlagDependencies) {
      expect(item).toMatchObject({
        afterState: 'unconditional',
        removedFlags: ['anchor-layout'],
        requiredFlags: [],
        missingFlags: [],
      });
    }
    for (const item of result.indeterminate) {
      expect(item.reason).toBe('missing-table-revision');
      if (expected.beforeTableRevision === null) expect(item.beforeState).toBe('unknown');
      if (expected.afterTableRevision === null) expect(item.afterState).toBe('unknown');
    }
  });

  it('scores only new dependencies across all PRs, including clean and uncertain cases', () => {
    const runs = corpus.cases.map(replay);
    expect(
      score(
        runs.flatMap((run) => run.labels),
        runs.flatMap((run) => run.observed),
      ),
    ).toEqual({
      truePositives: 9,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('loses one match when only the target version changes at the same feature count', () => {
    const { labels, observed } = replay(corpus.cases.find(({ id }) => id === 'introduced-flag')!);
    const wrongTarget = labels.map((label) =>
      label.id === 'menu' ? { ...label, target: { ...label.target!, version: '1.0' } } : label,
    );
    expect(wrongTarget.map(({ feature }) => feature)).toEqual(
      observed.map(({ feature }) => feature),
    );
    expect(score(wrongTarget, observed)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });

  it('requires the entire missing set and consumes each label only once', () => {
    const { labels, observed } = replay(
      corpus.cases.find(({ id }) => id === 'two-required-flags')!,
    );
    const both = labels.find(({ missingFlags }) => missingFlags.length === 2)!;
    const incomplete = labels.map((label) =>
      label === both ? { ...label, missingFlags: label.missingFlags.slice(1) } : label,
    );
    expect(score(incomplete, observed)).toMatchObject({
      truePositives: 5,
      falsePositives: 1,
      falseNegatives: 1,
    });
    expect(score(labels, [...observed, observed[0]!])).toMatchObject({
      truePositives: 6,
      falsePositives: 1,
      falseNegatives: 0,
    });
  });
});
