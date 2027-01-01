import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  analyzeRetryTerminalWrapperPropagation as analyze,
  RETRY_TERMINAL_WRAPPER_PROPAGATION_VERSION,
  type RetryTerminalWrapperDiagnostic as Diagnostic,
} from '../src/retry-terminal-wrapper-propagation.js';

type Input = Parameters<typeof analyze>[0];
type Label = Diagnostic & { layerChain: string[] };
type Case = {
  id: string;
  category: 'seeded' | 'clean' | 'incomplete' | 'mixed';
  input: Input;
  expected: Label[];
};

const path = new URL(
  '../../../fixtures/evaluation/wrapped-terminal-causes-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
  version: number;
  corpusId: string;
  checkerVersion: string;
  cases: Case[];
};
const confirmed = 'terminal-retried-after-wrapping';

// Bind the hand-labeled layers to the checker's source coordinates, starting at the origin.
function checkWitness(input: Input, { layerChain, ...diagnostic }: Label): Diagnostic {
  const { operation, errorChain, sources, policyIds, code } = diagnostic;
  expect(layerChain).toHaveLength(errorChain.length);
  expect(input.classifications).toContainEqual({
    operation,
    layer: layerChain[0],
    error: errorChain[0],
    kind: 'terminal',
    source: sources[0],
  });
  let index = 1;
  for (let hop = 1; hop < layerChain.length; hop++) {
    const conditional = code === 'incomplete' && hop === layerChain.length - 1;
    expect(input.translations).toContainEqual({
      operation,
      fromLayer: layerChain[hop - 1],
      fromError: errorChain[hop - 1],
      toLayer: layerChain[hop],
      toError: errorChain[hop],
      unconditional: !conditional,
      source: sources[index++],
    });
    if (!conditional) {
      expect(input.classifications).toContainEqual({
        operation,
        layer: layerChain[hop],
        error: errorChain[hop],
        kind: 'retryable',
        source: sources[index++],
      });
    }
  }
  for (const id of policyIds) {
    expect(input.policies).toContainEqual(
      expect.objectContaining({
        operation,
        layer: layerChain.at(-1),
        id,
        retryOn: expect.arrayContaining([errorChain.at(-1)]),
        source: sources[index++],
      }),
    );
  }
  expect(sources).toHaveLength(index);
  return diagnostic;
}

type Observation = { caseId: string; diagnostic: Diagnostic };

function score(expected: Observation[], actual: Observation[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('ResilienceGuard wrapped terminal causes corpus v1', () => {
  it('requires the complete case inventory and diagnostic counts by branch', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.corpusId).toBe('wrapped-terminal-causes-corpus-v1');
    expect(corpus.checkerVersion).toBe(RETRY_TERMINAL_WRAPPER_PROPAGATION_VERSION);
    const coverage = corpus.cases.map(({ id, category, expected }) => [
      id,
      category,
      expected.filter(({ code }) => code === confirmed).length,
      expected.filter(({ code }) => code === 'incomplete').length,
    ]);
    expect(coverage).toEqual([
      ['three-wrappers', 'seeded', 1, 0],
      ['converging-causes', 'seeded', 2, 0],
      ['shared-error-names', 'seeded', 1, 0],
      ['outer-terminal-handler', 'clean', 0, 0],
      ['retryable-origin', 'clean', 0, 0],
      ['missing-operation-translation', 'clean', 0, 0],
      ['missing-layer-translation', 'clean', 0, 0],
      ['conditional-middle', 'incomplete', 0, 1],
      ['conditional-sibling', 'mixed', 1, 1],
    ]);
  });

  it.each(corpus.cases)(
    'replays $id with exact witnesses in either input order',
    ({ input, expected }) => {
      const snapshot = structuredClone(input);
      const result = {
        checkerVersion: corpus.checkerVersion,
        evidenceLevel: 'static_tool',
        diagnostics: expected.map((label) => checkWitness(input, label)),
      };
      expect(analyze(input)).toStrictEqual(result);
      expect(input).toStrictEqual(snapshot);
      expect(
        analyze({
          policies: input.policies.toReversed(),
          classifications: input.classifications.toReversed(),
          translations: input.translations.toReversed(),
        }),
      ).toStrictEqual(result);
    },
  );

  it.each([
    [
      'missing-operation-translation',
      'refund',
      'gateway',
      'ProviderError',
      { operation: 'charge' },
    ],
    ['missing-layer-translation', 'ship', 'tracking', 'Failed', { fromLayer: 'shipping' }],
    ['missing-layer-translation', 'ship', 'shipping', 'Timeout', { fromError: 'Failed' }],
  ] as const)(
    'checks that changing one field would connect the unrelated route in %s (%s, %s, %s)',
    (id, operation, layer, error, change) => {
      const { input } = corpus.cases.find((item) => item.id === id)!;
      const translations = input.translations.map((edge) =>
        edge.operation === operation && edge.fromLayer === layer && edge.fromError === error
          ? { ...edge, ...change }
          : edge,
      );
      const result = analyze({ ...input, translations });
      expect(result.diagnostics.map(({ code }) => code)).toEqual([confirmed]);
    },
  );

  it('scores confirmed witnesses one to one and detects a wrong origin or reordered evidence', () => {
    const expected: Observation[] = [];
    const actual: Observation[] = [];
    let incomplete = 0;
    for (const { id, input, expected: labels } of corpus.cases) {
      for (const { layerChain: _layers, ...diagnostic } of labels) {
        if (diagnostic.code === confirmed) expected.push({ caseId: id, diagnostic });
      }
      for (const diagnostic of analyze(input).diagnostics) {
        if (diagnostic.code === confirmed) actual.push({ caseId: id, diagnostic });
        if (diagnostic.code === 'incomplete') incomplete++;
      }
    }
    const metrics = score(expected, actual);
    expect(metrics).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(incomplete).toBe(2);
    expect(score(expected, [...actual, actual[0]!])).toEqual({
      ...metrics,
      falsePositives: 1,
      precision: 5 / 6,
    });

    const wrongOrigin = structuredClone(expected);
    const origin = wrongOrigin.find(({ caseId }) => caseId === 'converging-causes')!;
    origin.diagnostic = {
      ...origin.diagnostic,
      sources: origin.diagnostic.sources.map((source, index) =>
        index === 0 ? { ...source, line: source.line + 1 } : source,
      ),
    };
    const control = score(wrongOrigin, actual);
    expect(control).toEqual({
      truePositives: 4,
      falsePositives: 1,
      misses: 1,
      precision: 0.8,
      recall: 0.8,
    });

    const wrongOrder = structuredClone(expected);
    const route = wrongOrder.find(({ caseId }) => caseId === 'three-wrappers')!;
    const sources = [...route.diagnostic.sources];
    [sources[1], sources[3]] = [sources[3]!, sources[1]!];
    route.diagnostic = { ...route.diagnostic, sources };
    expect(score(wrongOrder, actual)).toEqual(control);
    console.info('Wrapped terminal causes', { metrics, incomplete, control });
  });
});
