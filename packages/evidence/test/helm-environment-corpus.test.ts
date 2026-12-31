import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkHelmEnvReferences,
  type HelmEnvDiagnostic,
  type HelmEnvFinding,
  type HelmEnvObjectKind,
  type HelmEnvRenderSnapshot,
} from '../src/helm-env-references.js';

interface MissingRefLabel {
  readonly workload: {
    readonly apiVersion: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
  };
  readonly container: string;
  readonly targetKind: HelmEnvObjectKind;
  readonly targetName: string;
  readonly key: string | null;
}

interface CorpusCase {
  readonly id: string;
  readonly head: 'seeded' | 'seeded-corrected' | 'clean' | 'inconclusive';
  readonly input: {
    readonly baseline: HelmEnvRenderSnapshot;
    readonly render: HelmEnvRenderSnapshot;
    readonly renderContext: { readonly before: string; readonly after: string };
  };
  readonly expected: {
    readonly missingRequired: readonly MissingRefLabel[];
    readonly diagnostics: readonly HelmEnvDiagnostic[];
  };
}

interface Corpus {
  readonly version: number;
  readonly cases: readonly CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/helm-environment-corpus-v1/corpus.json', import.meta.url),
);

const requiredIds = [
  'seeded-configmap-key-removed',
  'corrected-configmap-key-restored',
  'clean-revision',
  'incomplete-render',
  'incompatible-render-context',
];

const forbiddenValueFields = new Set([
  'data',
  'stringData',
  'binaryData',
  'values',
  'value',
  'secret',
  'secretValue',
]);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function projectFinding(finding: HelmEnvFinding): MissingRefLabel {
  return {
    workload: {
      apiVersion: finding.workload.apiVersion,
      kind: finding.workload.kind,
      name: finding.workload.name,
      ...(finding.workload.namespace === undefined
        ? {}
        : { namespace: finding.workload.namespace }),
    },
    container: finding.container,
    targetKind: finding.target.kind,
    targetName: finding.target.name,
    key: finding.key ?? null,
  };
}

function scoreLabels(actual: readonly MissingRefLabel[], expected: readonly MissingRefLabel[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.findIndex((candidate) => canonical(candidate) === canonical(label));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function assertNoValueFields(value: unknown, path = '$'): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoValueFields(item, `${path}[${index}]`));
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      expect(forbiddenValueFields.has(key), `unexpected value field at ${path}.${key}`).toBe(false);
      assertNoValueFields(item, `${path}.${key}`);
    }
  }
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  assertNoValueFields(corpus);
  return corpus;
}

describe('InfraSentry Helm environment corpus v1', () => {
  it('includes the corpus in the evidence test cache inputs', () => {
    const configuration = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../turbo.json', import.meta.url)), 'utf8'),
    ) as { tasks: { '@ctr/evidence#test': { inputs: string[] } } };
    expect(configuration.tasks['@ctr/evidence#test'].inputs).toContain(
      '$TURBO_ROOT$/fixtures/evaluation/helm-environment-corpus-v1/corpus.json',
    );
  });

  it('replays every labeled case and scores newly missing references one to one', () => {
    const corpus = loadCorpus();
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let unavailableCases = 0;

    for (const item of corpus.cases) {
      const result = checkHelmEnvReferences(item.input);
      expect(result.evidenceCeiling, item.id).toBe('static_tool');
      expect(result.diagnostics, `${item.id}: diagnostics`).toEqual(item.expected.diagnostics);

      const actual = result.missingRequired.map(projectFinding);
      const measured = scoreLabels(actual, item.expected.missingRequired);
      expect(measured.extras, `${item.id}: extra missing references`).toBe(0);
      expect(measured.misses, `${item.id}: missed missing references`).toBe(0);

      if (item.expected.diagnostics.length > 0) {
        unavailableCases++;
        expect(actual, `${item.id}: inconclusive case cannot establish loss`).toEqual([]);
      } else {
        truePositives += measured.truePositives;
        extras += measured.extras;
        misses += measured.misses;
      }
    }

    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    console.info('InfraSentry helm-env-references corpus scores', {
      truePositives,
      extras,
      misses,
      precision,
      recall,
      unavailableCases,
    });
    expect({ truePositives, extras, misses, unavailableCases }).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      unavailableCases: 2,
    });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('keeps same-named Secret, second namespace, optional and external references separate', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(({ id }) => id === 'seeded-configmap-key-removed')!;
    const result = checkHelmEnvReferences(seeded.input);

    expect(result.missingRequired.every((f) => f.target.kind === 'ConfigMap')).toBe(true);
    expect(result.missingRequired.every((f) => f.workload.namespace === 'payments')).toBe(true);
    expect(result.missingRequired.map((f) => f.container).sort()).toEqual(['server', 'sidecar']);
    expect(result.optionalMissing.map((f) => f.key)).toEqual(['OPTIONAL_TOKEN']);
    expect(result.externalReferences.map((f) => f.target.name)).toEqual(['external-vault-creds']);
  });

  it('prevents incomplete renders and incompatible contexts from establishing loss', () => {
    const corpus = loadCorpus();

    const incomplete = corpus.cases.find(({ id }) => id === 'incomplete-render')!;
    const incompleteResult = checkHelmEnvReferences(incomplete.input);
    expect(incompleteResult.missingRequired).toEqual([]);
    expect(incompleteResult.diagnostics).toEqual([
      { code: 'render-unavailable', evidenceLevel: 'static_tool' },
    ]);

    const incompatible = corpus.cases.find(({ id }) => id === 'incompatible-render-context')!;
    const incompatibleResult = checkHelmEnvReferences(incompatible.input);
    expect(incompatibleResult.missingRequired).toEqual([]);
    expect(incompatibleResult.diagnostics).toEqual([
      { code: 'incomparable-render-context', evidenceLevel: 'static_tool' },
    ]);
  });

  it('counts a changed expected label as a miss and an extra', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(({ id }) => id === 'seeded-configmap-key-removed')!;
    const actual = checkHelmEnvReferences(seeded.input).missingRequired.map(projectFinding);
    const changed: MissingRefLabel[] = [
      { ...seeded.expected.missingRequired[0]!, targetKind: 'Secret' },
      seeded.expected.missingRequired[1]!,
    ];

    expect(scoreLabels(actual, changed)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
