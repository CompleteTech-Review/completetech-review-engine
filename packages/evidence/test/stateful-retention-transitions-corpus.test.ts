import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareHelmStatefulClaimRetention,
  type HelmRetentionField,
  type HelmRetentionPolicyValue,
  type HelmStatefulClaimRetentionTransition as Transition,
  type HelmStatefulSetDocument,
  type HelmStatefulSetRender,
} from '../src/helm-stateful-claim-retention.js';

type Policy = Partial<Record<HelmRetentionField, HelmRetentionPolicyValue>>;
type Namespace = 'blue' | 'green';
type Label = Pick<Transition, 'resource' | 'source' | 'field' | 'defaulted' | 'claimTemplates'>;

interface CorpusCase {
  id: string;
  before: Record<Namespace, Policy>;
  after: Record<Namespace, Policy>;
  expected: Label[];
}

interface Template {
  path: string;
  documents: (HelmStatefulSetDocument & { namespace: Namespace })[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/stateful-retention-transitions-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; before: Template; after: Template; cases: CorpusCase[] };

function render(item: CorpusCase, side: 'before' | 'after'): HelmStatefulSetRender {
  const { path, documents } = corpus[side];
  return {
    chart: { name: 'ledger', version: side === 'before' ? '1.0.0' : '1.1.0' },
    renderRevision: `${item.id}-${side}`,
    completeness: 'complete',
    templates: [
      {
        path,
        documents: documents.map((document) => {
          const policy = item[side][document.namespace];
          return Object.keys(policy).length === 0
            ? document
            : { ...document, persistentVolumeClaimRetentionPolicy: policy };
        }),
      },
    ],
  };
}

function replay(item: CorpusCase) {
  const result = compareHelmStatefulClaimRetention({
    before: render(item, 'before'),
    after: render(item, 'after'),
    renderContext: { before: 'local', after: 'local' },
  });
  expect(result.diagnostics, item.id).toEqual([]);
  expect(result.evidenceCeiling, item.id).toBe('static_tool');
  const actual = result.transitions.map(
    ({ resource, source, field, defaulted, claimTemplates, ...metadata }) => {
      expect(metadata, item.id).toEqual({
        code: 'retention-policy-changed-to-delete',
        chart: { name: 'ledger', beforeVersion: '1.0.0', afterVersion: '1.1.0' },
        renderRevision: { before: `${item.id}-before`, after: `${item.id}-after` },
        from: 'Retain',
        to: 'Delete',
        evidenceLevel: 'static_tool',
      });
      return { resource, source, field, defaulted, claimTemplates };
    },
  );
  return { id: item.id, expected: item.expected, actual };
}

function score(rows: ReturnType<typeof replay>[]) {
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  for (const { expected, actual } of rows) {
    const remaining = [...expected];
    for (const observation of actual) {
      const match = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
      if (match === -1) {
        falsePositives++;
      } else {
        remaining.splice(match, 1);
        truePositives++;
      }
    }
    falseNegatives += remaining.length;
  }
  const predicted = truePositives + falsePositives;
  const labeled = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: predicted ? truePositives / predicted : null,
    recall: labeled ? truePositives / labeled : null,
  };
}

const settings = [undefined, 'Retain', 'Delete'] as const;
const policies: Policy[] = settings.flatMap((whenDeleted) =>
  settings.map((whenScaled) => ({
    ...(whenDeleted === undefined ? {} : { whenDeleted }),
    ...(whenScaled === undefined ? {} : { whenScaled }),
  })),
);

function expectedTransitions(before: Policy, after: Policy): Label[] {
  const labels: Label[] = [];
  for (const field of ['whenDeleted', 'whenScaled'] as const) {
    const from = before[field] ?? 'Retain';
    const to = after[field] ?? 'Retain';
    if (from === 'Retain' && to === 'Delete') {
      labels.push({
        resource: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'db', namespace: 'blue' },
        source: {
          before: { templatePath: 'templates/db.yaml', documentIndex: 0 },
          after: { templatePath: 'templates/storage.yaml', documentIndex: 1 },
        },
        field,
        defaulted: { before: before[field] === undefined, after: false },
        claimTemplates: [
          { name: 'data', state: 'retained' },
          { name: 'logs', state: 'added' },
          { name: 'wal', state: 'removed' },
        ],
      });
    }
  }
  return labels;
}

const matrix: CorpusCase[] = policies.flatMap((before, i) =>
  policies.map((after, j) => ({
    id: `matrix-${i}-${j}`,
    before: { blue: before, green: { whenDeleted: 'Delete' } },
    after: { blue: after, green: { whenDeleted: 'Delete' } },
    expected: expectedTransitions(before, after),
  })),
);

describe('InfraSentry StatefulSet claim retention transitions v1', () => {
  it('scores the hand-labeled seeds and clean controls one to one', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, expected }) => [id, expected.length])).toEqual([
      ['seeded-deletion', 1],
      ['seeded-scale-down', 1],
      ['seeded-opposite-directions', 2],
      ['seeded-both-fields', 2],
      ['clean-defaults', 0],
      ['clean-existing-and-reversed', 0],
    ]);
    expect(score(corpus.cases.map(replay))).toEqual({
      truePositives: 6,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('replays all ordered policy pairs against independent effective defaults', () => {
    expect(
      new Set(matrix.map(({ before, after }) => JSON.stringify([before.blue, after.blue]))).size,
    ).toBe(81);
    expect(matrix.filter(({ expected }) => !expected.length)).toHaveLength(49);
    expect(matrix.filter(({ expected }) => expected.length === 2)).toHaveLength(4);
    const rows = matrix.map(replay);
    for (const row of rows) {
      expect(row.actual, row.id).toEqual(row.expected);
    }
    expect(score(rows)).toEqual({
      truePositives: 36,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it.each(['field', 'resource', 'source', 'claimTemplates', 'defaulted'] as const)(
    'loses precision and recall when opposite transitions trade %s',
    (key) => {
      const rows = corpus.cases.map(replay);
      const opposite = rows.find(({ id }) => id === 'seeded-opposite-directions')!;
      const [first, second] = opposite.actual;
      opposite.actual = [
        { ...first!, [key]: second![key] },
        { ...second!, [key]: first![key] },
      ];
      expect(score(rows)).toEqual({
        truePositives: 4,
        falsePositives: 2,
        falseNegatives: 2,
        precision: 4 / 6,
        recall: 4 / 6,
      });
    },
  );

  it('cannot use a duplicate observation to cover the other field', () => {
    const both = replay(corpus.cases.find(({ id }) => id === 'seeded-both-fields')!);
    const duplicate = both.actual[0]!;
    expect(score([{ ...both, actual: [duplicate, duplicate] }])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
