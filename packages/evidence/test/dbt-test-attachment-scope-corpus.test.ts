import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareDbtTestColumnScope,
  type DbtTestColumnAttachment,
  type DbtTestColumnScopeChange,
} from '../src/dbt-test-column-scope.js';
import {
  compareDbtTestDependencyRemoval,
  type DbtTestDependencyManifest,
} from '../src/dbt-test-dependency-removal.js';

type ProjectTest = Omit<DbtTestColumnAttachment, 'enabled' | 'resolved'> & {
  otherModelIds: string[];
};
type DependencyLoss = {
  logicalTestId: string;
  modelId: string;
  remainingDependencyIds: string[];
  remainingLogicalTestIds: string[];
};
type Labels = { columns: DbtTestColumnScopeChange[]; dependencies: DependencyLoss[] };
type Revision = 'original' | 'wide' | 'partial' | 'reordered' | 'moved';
type Case = { id: string; base: Revision; head: Revision; expected: Labels };
type Corpus = {
  version: number;
  project: {
    models: DbtTestDependencyManifest['nodes'];
    sources: DbtTestDependencyManifest['sources'];
    revisions: Record<Revision, ProjectTest[]>;
  };
  cases: Case[];
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/dbt-test-attachment-scope-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Corpus;

function inventories(revision: Revision) {
  const { models, sources, revisions } = corpus.project;
  const tests = revisions[revision]!;
  const attachments = tests.map(({ otherModelIds: _otherModelIds, ...attachment }) => ({
    ...attachment,
    enabled: true,
    resolved: true,
  }));
  const nodes = tests.map(({ testId, modelId, otherModelIds }) => ({
    unique_id: testId,
    resource_type: 'test',
    depends_on: { nodes: [modelId, ...otherModelIds] },
  }));
  const identities = new Map(tests.map(({ testId, logicalTestId }) => [testId, logicalTestId]));
  return {
    columns: { complete: true, attachments },
    manifest: { nodes: [...models, ...nodes], sources },
    logicalId(testId: string) {
      const id = identities.get(testId);
      if (!id) throw new Error(`Unknown test in ${revision}: ${testId}`);
      return id;
    },
  };
}

function replay({ id, base, head }: Case): Labels {
  const before = inventories(base);
  const after = inventories(head);
  const scope = compareDbtTestColumnScope({ base: before.columns, head: after.columns });
  const edges = compareDbtTestDependencyRemoval({ before: before.manifest, after: after.manifest });
  expect(scope.evidenceLevel, id).toBe('model_inferred');
  expect(edges.evidenceLevel, id).toBe('model_inferred');
  expect(scope.uncomparable, id).toEqual([]);
  expect(edges.diagnostics, id).toEqual([]);
  return {
    columns: [...scope.changes],
    dependencies: edges.removals.map((edge) => ({
      logicalTestId: after.logicalId(edge.test_id),
      modelId: edge.model_id,
      remainingDependencyIds: [...edge.remaining_dependency_ids],
      remainingLogicalTestIds: edge.remaining_test_ids.map(after.logicalId).sort(),
    })),
  };
}

function score<T>(expected: T[], observed: T[]) {
  const remaining = [...expected];
  for (const finding of observed) {
    const match = remaining.findIndex((label) => isDeepStrictEqual(label, finding));
    if (match >= 0) remaining.splice(match, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    extras: observed.length - truePositives,
    misses: remaining.length,
    precision: observed.length ? truePositives / observed.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('dbt test attachment scope corpus v1', () => {
  it('pins the seeded and clean transitions and the same three logical tests throughout', () => {
    expect(corpus.version).toBe(1);
    expect(
      corpus.cases.map(({ id, base, head, expected }) => [
        id,
        base,
        head,
        expected.columns.length,
        expected.dependencies.length,
      ]),
    ).toEqual([
      ['column-to-model', 'original', 'wide', 1, 0],
      ['one-direct-edge-removed', 'wide', 'partial', 0, 1],
      ['both-losses', 'original', 'partial', 1, 1],
      ['clean-reorder', 'original', 'reordered', 0, 0],
      ['clean-move-with-indirect-ancestry', 'partial', 'moved', 0, 0],
      ['clean-restoration', 'partial', 'original', 0, 0],
    ]);
    for (const tests of Object.values(corpus.project.revisions)) {
      expect(tests.map((test) => test.logicalTestId).sort()).toEqual([
        'customers.key',
        'orders.key',
        'refunds.reconcile',
      ]);
    }
  });

  it('keeps equal column names model-specific and retains the indirect route to orders', () => {
    const { original, wide, partial, reordered, moved } = corpus.project.revisions;
    const orders = original.find((test) => test.logicalTestId === 'orders.key')!;
    const customers = original.find((test) => test.logicalTestId === 'customers.key')!;
    expect(orders.scope).toEqual({ kind: 'column', columnName: 'customer_id' });
    expect(customers.scope).toEqual(orders.scope);
    expect(customers.modelId).not.toBe(orders.modelId);
    expect(orders.equivalenceKey).toBe('customer_key_present');
    expect(customers.equivalenceKey).toBe(orders.equivalenceKey);
    expect(inventories('wide').manifest).toEqual(inventories('original').manifest);
    expect(wide).toEqual(
      original.map((test) => (test === orders ? { ...test, scope: { kind: 'model' } } : test)),
    );
    const multi = wide.find((test) => test.logicalTestId === 'refunds.reconcile')!;
    expect(multi.otherModelIds).toEqual([orders.modelId, customers.modelId]);
    expect(partial).toEqual(
      wide.map((test) => (test === multi ? { ...test, otherModelIds: [customers.modelId] } : test)),
    );
    expect(corpus.project.models).toContainEqual({
      unique_id: multi.modelId,
      resource_type: 'model',
      depends_on: { nodes: [orders.modelId] },
    });
    expect(reordered).toEqual(
      original.map((test) =>
        test.logicalTestId === multi.logicalTestId
          ? { ...test, otherModelIds: [...test.otherModelIds].reverse() }
          : test,
      ),
    );
    expect(moved).toEqual(
      partial.map((test) =>
        test.logicalTestId === customers.logicalTestId
          ? { ...test, testId: 'test.shop.moved_customer_key' }
          : test,
      ),
    );
    expect(customers.testId).not.toBe('test.shop.moved_customer_key');
  });

  it('scores column changes and direct edge removals independently within each case', () => {
    const results = corpus.cases.map((item) => ({ ...item, actual: replay(item) }));
    for (const kind of ['columns', 'dependencies'] as const) {
      const labels = (side: 'expected' | 'actual') =>
        results.flatMap((item) => item[side][kind].map((label) => ({ caseId: item.id, label })));
      const metrics = score(labels('expected'), labels('actual'));
      console.info(kind, metrics);
      expect(metrics, kind).toEqual({
        truePositives: 2,
        extras: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
    }
    for (const { id, expected, actual } of results) expect(actual, id).toEqual(expected);
  });

  it('counts a duplicate observation only once toward recall', () => {
    const item = corpus.cases.find(({ id }) => id === 'one-direct-edge-removed')!;
    const { dependencies } = replay(item);
    expect(score(item.expected.dependencies, [...dependencies, ...dependencies])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });

  it('counts a wrong logical test label as an extra and a miss in either comparison', () => {
    const item = corpus.cases.find(({ id }) => id === 'both-losses')!;
    const actual = replay(item);
    const wrong = { truePositives: 0, extras: 1, misses: 1, precision: 0, recall: 0 };
    for (const kind of ['columns', 'dependencies'] as const) {
      const changed = item.expected[kind].map((label) => ({
        ...label,
        logicalTestId: 'customers.key',
      }));
      expect(score(changed, actual[kind]), kind).toEqual(wrong);
    }
  });
});
