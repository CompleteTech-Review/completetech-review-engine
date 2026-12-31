import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  findHelmContainerEnvOrderRegressions,
  type HelmEnvOrderContainer,
  type HelmEnvOrderFinding,
  type HelmEnvOrderRender,
} from '../src/helm-container-env-order.js';

type Label = HelmEnvOrderFinding & { apiVersion: string };

interface CorpusCase {
  id: string;
  category: 'seeded' | 'clean' | 'baseline' | 'unsupported';
  before: HelmEnvOrderRender;
  after: HelmEnvOrderRender;
  findings: Label[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/helm-env-expansion-order-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function replay({ id, before, after }: CorpusCase) {
  const result = findHelmContainerEnvOrderRegressions({ before, after });
  expect(result.status, id).toBe('complete');
  expect(result.limitations, id).toEqual([]);
  expect(result.evidenceCeiling, id).toBe('static_tool');

  // The helper returns kind/name. Recover the API version from its reported location.
  const predictions = result.findings.map((finding) => {
    const document = after.templates
      .find((template) => template.path === finding.templatePath)
      ?.documents.find((entry) => entry.documentIndex === finding.documentIndex);
    if (!document) throw new Error(`${id}: finding outside the decoded render`);
    return { ...finding, apiVersion: document.apiVersion };
  });
  return { result, predictions };
}

function score(predictions: readonly Label[], labels: readonly Label[]) {
  const unmatched = [...labels];
  for (const prediction of predictions) {
    const index = unmatched.findIndex((label) => isDeepStrictEqual(label, prediction));
    if (index >= 0) unmatched.splice(index, 1);
  }
  const tp = labels.length - unmatched.length;
  return { tp, fp: predictions.length - tp, fn: unmatched.length };
}

function rates({ tp, fp, fn }: ReturnType<typeof score>) {
  return {
    precision: tp + fp ? tp / (tp + fp) : null,
    recall: tp + fn ? tp / (tp + fn) : null,
  };
}

function withoutEnvOrder(render: HelmEnvOrderRender) {
  const sorted = (container: HelmEnvOrderContainer) => ({
    ...container,
    env: container.env?.toSorted((a, b) => a.name.localeCompare(b.name)),
  });
  return render.templates.map((template) => ({
    ...template,
    documents: template.documents.map((document) => ({
      ...document,
      containers: document.containers.map(sorted),
      initContainers: document.initContainers?.map(sorted),
    })),
  }));
}

describe('InfraSentry Helm env expansion order corpus v1', () => {
  it('pins the case inventory and separates unsupported syntax from clean reorders', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, category }) => [id, category]).sort()).toEqual([
      ['baseline-gaps', 'baseline'],
      ['escaped-dollars', 'clean'],
      ['init-twin', 'seeded'],
      ['malformed-expansions', 'unsupported'],
      ['multiple-sources', 'seeded'],
      ['ordinary-twins', 'seeded'],
      ['safe-reorder', 'clean'],
      ['shell-expansions', 'unsupported'],
    ]);
  });

  it('scores newly broken dependencies one to one within each supported pair', () => {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    let excluded = 0;
    for (const item of corpus.cases) {
      const { result, predictions } = replay(item);
      expect(item.findings.length > 0, item.id).toBe(item.category === 'seeded');
      expect(item.after, item.id).not.toEqual(item.before);
      if (item.category !== 'baseline') {
        expect(withoutEnvOrder(item.after), item.id).toEqual(withoutEnvOrder(item.before));
        expect(result.preExistingOutOfOrder, item.id).toEqual([]);
        expect(result.unresolvedReferences, item.id).toEqual([]);
      }
      if (item.category === 'unsupported') {
        expect(predictions, item.id).toEqual([]);
        excluded++;
        continue;
      }
      const counts = score(predictions, item.findings);
      expect(counts, item.id).toEqual({ tp: item.findings.length, fp: 0, fn: 0 });
      tp += counts.tp;
      fp += counts.fp;
      fn += counts.fn;
    }
    expect({ tp, fp, fn, ...rates({ tp, fp, fn }), excluded }).toEqual({
      tp: 4,
      fp: 0,
      fn: 0,
      precision: 1,
      recall: 1,
      excluded: 2,
    });
  });

  it('keeps previously missing and late sources out of the regression labels', () => {
    const item = corpus.cases.find(({ id }) => id === 'baseline-gaps')!;
    const baseline = findHelmContainerEnvOrderRegressions({
      before: item.before,
      after: item.before,
    });
    expect(baseline.unresolvedReferences.map((ref) => ref.sourceName)).toEqual([
      'ABSENT',
      'REGION',
    ]);
    const { result } = replay(item);
    expect(result.preExistingOutOfOrder.map((ref) => ref.sourceName)).toEqual(['LATE', 'REGION']);
    expect(result.unresolvedReferences.map((ref) => ref.sourceName)).toEqual(['ABSENT']);
    expect(result.findings).toEqual([]);
  });

  it('charges both an extra and a miss for a prediction assigned to a twin', () => {
    const item = corpus.cases.find(({ id }) => id === 'ordinary-twins')!;
    const workload = item.before.templates[0]!.documents[0]!;
    const [writer, mirror] = workload.containers;
    expect(mirror!.env).toEqual(writer!.env);
    expect(workload.initContainers![0]).toEqual(writer);
    const { predictions } = replay(item);
    expect(score(predictions, item.findings)).toEqual({ tp: 1, fp: 0, fn: 0 });
    const original = predictions[0]!;
    for (const misplaced of [
      { ...original, container: mirror!.name },
      { ...original, containerScope: 'initContainer' as const },
      { ...original, namespace: 'default' },
    ]) {
      const counts = score([misplaced], item.findings);
      expect(counts).toEqual({ tp: 0, fp: 1, fn: 1 });
      expect(rates(counts)).toEqual({ precision: 0, recall: 0 });
    }
    expect(score([original, original], item.findings)).toEqual({ tp: 1, fp: 1, fn: 0 });
  });
});
