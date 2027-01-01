import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareHelmPodDnsPolicies,
  type HelmPodDnsPolicyDiagnostic,
  type HelmPodDnsPolicyFinding,
  type HelmPodDnsPolicyRender,
} from '../src/helm-pod-dns-policy-fit.js';

type Transition = Pick<
  HelmPodDnsPolicyFinding,
  'workload' | 'beforeLocation' | 'afterLocation' | 'from' | 'to'
>;

interface CorpusCase {
  id: string;
  before: string;
  after: string;
  expected: {
    status: 'complete' | 'inconclusive';
    diagnostics: HelmPodDnsPolicyDiagnostic[];
    findings: HelmPodDnsPolicyFinding[];
    clean: Transition[];
  };
}

const fixture = new URL(
  '../../../fixtures/evaluation/pod-dns-transition-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as {
  version: number;
  renders: Record<string, HelmPodDnsPolicyRender>;
  cases: CorpusCase[];
};

function score(
  actual: readonly HelmPodDnsPolicyFinding[],
  expected: readonly HelmPodDnsPolicyFinding[],
) {
  const unmatched = [...expected];
  for (const finding of actual) {
    const index = unmatched.findIndex((label) => isDeepStrictEqual(label, finding));
    if (index >= 0) unmatched.splice(index, 1);
  }
  const truePositives = expected.length - unmatched.length;
  return { truePositives, extras: actual.length - truePositives, misses: unmatched.length };
}

// Check the controls against the render too. A missing workload would also be silent.
function checkInventory(
  render: HelmPodDnsPolicyRender,
  labels: Transition[],
  side: 'before' | 'after',
) {
  const expected = labels.map(({ workload, beforeLocation, afterLocation, from, to }) => ({
    workload,
    location: side === 'before' ? beforeLocation : afterLocation,
    state: side === 'before' ? from : to,
  }));
  const actual = render.templates.flatMap(({ path, documents }) =>
    documents.map(({ documentIndex, workload: { podTemplate, ...workload } }) => ({
      workload,
      location: { templatePath: path, documentIndex },
      state: {
        hostNetwork: podTemplate.hostNetwork ?? false,
        dnsPolicy: podTemplate.dnsPolicy ?? 'ClusterFirst',
        hostNetworkDefaulted: podTemplate.hostNetwork === undefined,
        dnsPolicyDefaulted: podTemplate.dnsPolicy === undefined,
      },
    })),
  );
  expect(expected).toHaveLength(actual.length);
  expect(expected).toEqual(expect.arrayContaining(actual));
}

function reorder(render: HelmPodDnsPolicyRender): HelmPodDnsPolicyRender {
  return {
    ...render,
    templates: render.templates.toReversed().map((template) => ({
      ...template,
      documents: template.documents.toReversed(),
    })),
  };
}

describe('Helm pod DNS transition corpus v1', () => {
  it('scores only unambiguous transitions and checks both chart locations in either render order', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'host-network-switch',
      'corrected-switch',
      'policy-loss',
      'clean-transitions',
      'incomplete-head',
      'failed-base',
      'ambiguous-base',
    ]);

    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let clean = 0;
    const unscored: string[] = [];
    for (const item of corpus.cases) {
      const { id, expected } = item;
      const before = corpus.renders[item.before]!;
      const after = corpus.renders[item.after]!;
      const result = compareHelmPodDnsPolicies({ before, after });
      expect(result, id).toStrictEqual({
        status: expected.status,
        diagnostics: expected.diagnostics,
        findings: expected.findings,
        evidenceCeiling: 'static_tool',
      });
      expect(compareHelmPodDnsPolicies({ before: reorder(before), after }), id).toStrictEqual(
        result,
      );
      expect(compareHelmPodDnsPolicies({ before, after: reorder(after) }), id).toStrictEqual(
        result,
      );

      if (result.status === 'inconclusive' || result.diagnostics.length > 0) {
        expect(result.findings, id).toEqual([]);
        expect(expected.clean, id).toEqual([]);
        unscored.push(id);
        continue;
      }

      const transitions = [...expected.findings, ...expected.clean];
      checkInventory(before, transitions, 'before');
      checkInventory(after, transitions, 'after');
      const counts = score(result.findings, expected.findings);
      truePositives += counts.truePositives;
      extras += counts.extras;
      misses += counts.misses;
      clean += expected.clean.length;
    }

    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    const metrics = { truePositives, extras, misses, precision, recall, clean, unscored };
    console.info('Helm pod DNS transitions', metrics);
    expect(metrics).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      clean: 10,
      unscored: ['incomplete-head', 'failed-base', 'ambiguous-base'],
    });
  });

  it('penalizes wrong source and defaulting labels and counts duplicate findings only once', () => {
    const item = corpus.cases.find(({ id }) => id === 'host-network-switch')!;
    const { findings } = compareHelmPodDnsPolicies({
      before: corpus.renders[item.before]!,
      after: corpus.renders[item.after]!,
    });
    const blue = item.expected.findings[0]!;
    const agent = item.expected.findings[1]!;
    const green = item.expected.clean[0]!;
    expect(blue.workload).toEqual({ namespace: 'blue', kind: 'Deployment', name: 'api' });
    expect(green.workload).toEqual({ ...blue.workload, namespace: 'green' });
    const wrongSource = { ...blue, afterLocation: green.afterLocation };
    expect(score(findings, [wrongSource, agent])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
    });
    const wrongDefault = { ...blue, to: { ...blue.to, dnsPolicyDefaulted: false } };
    expect(score(findings, [wrongDefault, agent])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
    });
    expect(score([...findings, findings[0]!], item.expected.findings)).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 0,
    });
  });
});
