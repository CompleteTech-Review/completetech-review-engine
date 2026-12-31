import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { checkHelmEnvReferences, type HelmEnvRenderSnapshot } from '../src/helm-env-references.js';
import {
  detectHelmEnvSourceRetargets,
  type HelmEnvSourceRetarget,
  type HelmEnvSourceRetargetResult,
} from '../src/helm-env-source-retarget.js';

interface CorpusCase {
  id: string;
  input: Parameters<typeof detectHelmEnvSourceRetargets>[0];
  expected: Pick<HelmEnvSourceRetargetResult, 'retargets' | 'uncertain'>;
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/helm-env-binding-exchange-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function score(
  expected: readonly HelmEnvSourceRetarget[],
  actual: readonly HelmEnvSourceRetarget[],
) {
  const remaining = [...expected];
  for (const change of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, change));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function assertNoValueFields(node: unknown): void {
  if (node === null || typeof node !== 'object') return;
  for (const [key, child] of Object.entries(node)) {
    expect(key).not.toMatch(/^(data|stringData|binaryData|values|value|secret|secretValue)$/);
    assertNoValueFields(child);
  }
}

function withCallerFields(render: HelmEnvRenderSnapshot): HelmEnvRenderSnapshot {
  const copy = structuredClone(render);
  const extra = { callerNote: 'omit-from-replay' };
  for (const object of copy.objects) Object.assign(object, extra);
  for (const { workload, containers } of copy.workloads) {
    Object.assign(workload, extra);
    Object.assign(workload.source, extra);
    for (const container of containers) {
      Object.assign(container, extra);
      for (const reference of container.references) Object.assign(reference, extra);
    }
  }
  return copy;
}

describe('InfraSentry Helm environment binding exchange corpus v1', () => {
  it('pins the render pairs and checks the key inventories on both sides', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'swap-pools',
      'configmap-to-secret',
      'clean-container-reorder',
      'duplicate-variable',
      'missing-local-key',
    ]);
    const [swap, move, reorder] = corpus.cases;
    expect(swap!.input.after).toStrictEqual(move!.input.before);
    expect(
      swap!.input.before.workloads.map(({ workload }) => [workload.namespace, workload.name]),
    ).toEqual([
      ['blue', 'gateway'],
      ['green', 'gateway'],
    ]);
    const original = reorder!.input.before.workloads[0]!;
    expect(original.containers.map(({ name }) => name)).toEqual(['api', 'worker']);
    expect(reorder!.input.after.workloads).toStrictEqual([
      { ...original, containers: [...original.containers].reverse() },
    ]);

    for (const { id, input } of corpus.cases) {
      expect(input.renderContext.before, id).toBe(input.renderContext.after);
      expect(input.after.objects, id).toStrictEqual(input.before.objects);
      for (const side of ['before', 'after'] as const) {
        const checked = checkHelmEnvReferences({ render: input[side] });
        expect(checked.diagnostics, id).toEqual([]);
        expect(checked.externalReferences, id).toEqual([]);
        expect(checked.unknownReferences, id).toEqual([]);
        expect(checked.optionalMissing, id).toEqual([]);
        if (id === 'missing-local-key' && side === 'after') {
          expect(checked.missingRequired).toMatchObject([
            { code: 'missing-key', target: { namespace: 'blue' }, key: 'next' },
          ]);
        } else {
          expect(checked.missingRequired, id).toEqual([]);
        }
      }
    }
  });

  it('scores full retargets once per case and reports uncertain variables separately', () => {
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    const uncertainCases: string[] = [];
    for (const { id, input, expected } of corpus.cases) {
      const { retargets, ...metadata } = detectHelmEnvSourceRetargets(input);
      expect(metadata, id).toStrictEqual({
        uncertain: expected.uncertain,
        evidenceCeiling: 'static_tool',
      });
      if (expected.uncertain.length) {
        expect(expected.retargets, id).toEqual([]);
        expect(retargets, id).toEqual([]);
        uncertainCases.push(id);
        continue;
      }

      const measured = score(expected.retargets, retargets);
      expect(measured, id).toEqual({
        truePositives: expected.retargets.length,
        extras: 0,
        misses: 0,
      });
      truePositives += measured.truePositives;
      extras += measured.extras;
      misses += measured.misses;
    }

    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    const totals = { truePositives, extras, misses, precision, recall };
    console.info('Helm binding exchange v1', { ...totals, uncertainCases });
    expect(uncertainCases).toEqual(['duplicate-variable', 'missing-local-key']);
    expect(totals).toEqual({ truePositives: 3, extras: 0, misses: 0, precision: 1, recall: 1 });
  });

  it('keeps values and arbitrary caller fields out of findings and uncertainties', () => {
    assertNoValueFields(corpus);
    for (const { id, input } of corpus.cases) {
      const result = detectHelmEnvSourceRetargets({
        before: withCallerFields(input.before),
        after: withCallerFields(input.after),
        renderContext: input.renderContext,
      });
      assertNoValueFields(result);
      expect(JSON.stringify(result), id).not.toContain('omit-from-replay');
      expect(result, id).toStrictEqual(detectHelmEnvSourceRetargets(input));
      for (const entry of [...result.retargets, ...result.uncertain]) {
        expect(entry.evidenceLevel, id).toBe('static_tool');
      }
    }
  });

  it('counts a substituted binding, shifted coordinate or duplicate as one miss and one extra', () => {
    const swap = corpus.cases.find(({ id }) => id === 'swap-pools')!;
    const actual = detectHelmEnvSourceRetargets(swap.input).retargets;
    const read = swap.expected.retargets.find(({ identity }) => identity.envName === 'READ_POOL')!;
    const write = swap.expected.retargets.find(
      ({ identity }) => identity.envName === 'WRITE_POOL',
    )!;
    const { before, after } = write;
    const replacements: HelmEnvSourceRetarget[] = [
      { ...write, after: { ...after, binding: { ...after.binding, kind: 'Secret' } } },
      {
        ...write,
        before: {
          ...before,
          source: { ...before.source, documentIndex: before.source.documentIndex + 1 },
        },
      },
    ];
    const penalty = { truePositives: 1, extras: 1, misses: 1 };
    for (const replacement of replacements) {
      expect(score([read, replacement], actual)).toEqual(penalty);
    }
    expect(score(swap.expected.retargets, [actual[0]!, actual[0]!])).toEqual(penalty);
  });
});
