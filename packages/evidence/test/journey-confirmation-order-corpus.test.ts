import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareJourneyConfirmationBypass,
  type JourneyConfirmationBypassInput as Input,
  type JourneyConfirmationBypassDiagnostic as Diagnostic,
  type JourneyConfirmationGraph as Graph,
  type JourneyConfirmationStateRef as StateRef,
} from '../src/journey-confirmation-bypass.js';

type Finding = Exclude<Diagnostic, { code: 'inconclusive' }>;
type Label = {
  flowId: string;
  start: string;
  success: string;
  code: Finding['code'];
};
type Case = {
  id: string;
  input: Input;
  expected: { status: 'complete' | 'inconclusive'; labels: Label[] };
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/journey-confirmation-order-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: Case[] };

const key = ({ flowId, start, success, code }: Label) =>
  JSON.stringify([flowId, start, success, code]);

function score(actual: Label[], expected: Label[]) {
  const remaining = expected.map(key);
  let tp = 0;
  for (const label of actual) {
    const index = remaining.indexOf(key(label));
    if (index < 0) continue;
    remaining.splice(index, 1);
    tp++;
  }
  return {
    tp,
    fp: actual.length - tp,
    fn: remaining.length,
    precision: actual.length ? tp / actual.length : null,
    recall: expected.length ? tp / expected.length : null,
  };
}

function classify(input: Input, actions: string[]): Label['code'] | undefined {
  const dependent = actions.indexOf(input.dependentAction);
  const prerequisite = actions.indexOf(input.prerequisiteAction);
  if (dependent < 0) return;
  if (prerequisite < 0) return 'prerequisite-skipped';
  if (dependent < prerequisite) return 'confirmation-order-bypass';
}

// Enumerate whole walks, including repeated states. A fixed depth keeps cycles
// finite. Every credited witness must fit, so all shorter walks are examined.
function enumerate(input: Input, graph: Graph) {
  const lengths = new Map<string, number[]>();
  for (const { flowId, state: start } of graph.starts) {
    function visit(state: string, actions: string[]) {
      const here = (ref: StateRef) => ref.flowId === flowId && ref.state === state;
      if (graph.cancellationStates?.some(here)) return;
      const code = classify(input, actions);
      if (code && graph.successStates.some(here)) {
        const id = key({ flowId, start, success: state, code });
        lengths.set(id, [...(lengths.get(id) ?? []), actions.length]);
      }
      if (actions.length === 5) return;
      for (const edge of graph.edges) {
        if (edge.flowId === flowId && edge.sourceState === state)
          visit(edge.destinationState, [...actions, edge.action]);
      }
    }
    visit(start, []);
  }
  return lengths;
}

function verifyWitness(input: Input, { flowId, code, witness }: Finding): Label {
  const { after } = input;
  expect(witness.length).toBeGreaterThan(0);
  const start = witness[0]!.sourceState;
  expect(after.starts).toContainEqual({ flowId, state: start });
  let state = start;
  for (const edge of witness) {
    expect(edge.flowId).toBe(flowId);
    expect(edge.sourceState).toBe(state);
    expect(after.edges).toContainEqual(edge);
    expect(after.cancellationStates ?? []).not.toContainEqual({ flowId, state });
    state = edge.destinationState;
  }
  expect(after.successStates).toContainEqual({ flowId, state });
  expect(after.cancellationStates ?? []).not.toContainEqual({ flowId, state });
  const actions = witness.map((edge) => edge.action);
  expect(classify(input, actions)).toBe(code);
  return { flowId, start, success: state, code };
}

function reversed(graph: Graph): Graph {
  return {
    ...graph,
    starts: [...graph.starts].reverse(),
    successStates: [...graph.successStates].reverse(),
    edges: [...graph.edges].reverse(),
  };
}

function replay({ input, expected }: Case) {
  const result = compareJourneyConfirmationBypass(input);
  expect(result.status).toBe(expected.status);
  expect(result.validatorVersion).toBe('1.0.0');
  expect(result.evidenceLevel).toBe('model_inferred');
  expect(
    compareJourneyConfirmationBypass({
      ...input,
      before: reversed(input.before),
      after: reversed(input.after),
    }),
  ).toEqual(result);

  if (expected.status === 'inconclusive') {
    expect(input.before.complete && input.after.complete).toBe(false);
    expect(expected.labels).toEqual([]);
    expect(result.diagnostics).toEqual([{ code: 'inconclusive', evidenceLevel: 'model_inferred' }]);
    return;
  }

  expect(input.before.complete && input.after.complete).toBe(true);
  const before = enumerate(input, input.before);
  const after = enumerate(input, input.after);
  const introduced = [...after.keys()].filter((id) => !before.has(id));
  expect(introduced.sort()).toEqual(expected.labels.map(key).sort());

  return result.diagnostics.map((diagnostic) => {
    expect(diagnostic.evidenceLevel).toBe('model_inferred');
    if (diagnostic.code === 'inconclusive') throw new Error('Unexpected inconclusive diagnostic');
    const label = verifyWitness(input, diagnostic);
    const lengths = after.get(key(label));
    expect(lengths).toBeDefined();
    expect(diagnostic.witness.length).toBe(Math.min(...lengths!));
    return label;
  });
}

describe('journey confirmation order corpus v1', () => {
  it('matches new bypasses one to one within each complete case', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual([
      'checkout-routes',
      'corrected-order',
      'cyclic-retry',
      'incomplete-revision',
      'shared-endpoints',
    ]);
    const observed: Label[] = [];
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (const item of corpus.cases) {
      const actual = replay(item);
      if (item.id === 'incomplete-revision') {
        expect(actual).toBeUndefined();
        continue;
      }
      if (!actual) throw new Error(`Unexpected inconclusive case: ${item.id}`);
      if (item.id === 'corrected-order') expect(actual).toEqual([]);
      observed.push(...actual);
      const labels = item.expected.labels;
      const counts = score(actual, labels);
      expect(counts, item.id).toMatchObject({ tp: labels.length, fp: 0, fn: 0 });
      tp += counts.tp;
      fp += counts.fp;
      fn += counts.fn;
    }
    expect(observed.filter((label) => label.code === 'prerequisite-skipped')).toHaveLength(3);
    expect(observed.filter((label) => label.code === 'confirmation-order-bypass')).toHaveLength(3);
    expect({ tp, fp, fn }).toEqual({ tp: 6, fp: 0, fn: 0 });
    expect(tp / (tp + fp)).toBe(1);
    expect(tp / (tp + fn)).toBe(1);
  });

  it('distinguishes the persistent route from new starts, endpoints and action orders', () => {
    const { input } = corpus.cases.find((item) => item.id === 'checkout-routes')!;
    const persistent = key({
      flowId: 'checkout',
      start: 'cart',
      success: 'receipt',
      code: 'prerequisite-skipped',
    });
    expect([...enumerate(input, input.before).keys()]).toEqual([persistent]);
    expect(enumerate(input, input.after).has(persistent)).toBe(true);
  });

  it('chooses a shortest retry despite two tied walks and a longer alternative', () => {
    const { input, expected } = corpus.cases.find((item) => item.id === 'cyclic-retry')!;
    const lengths = enumerate(input, input.after).get(key(expected.labels[0]!));
    expect(lengths?.sort((a, b) => a - b)).toEqual([4, 4, 5]);
    expect(compareJourneyConfirmationBypass(input).diagnostics).toMatchObject([
      {
        witness: ['app', 'review', 'ready', 'booked'].map((destinationState) => ({
          destinationState,
        })),
      },
    ]);
  });

  it('stops at a cancelled success only in the flow that declares it', () => {
    const { input } = corpus.cases.find((item) => item.id === 'shared-endpoints')!;
    const cancelled = { flowId: 'collection', state: 'done' };
    expect(input.after.successStates).toContainEqual(cancelled);
    expect(input.after.cancellationStates).toContainEqual(cancelled);
    const actual = compareJourneyConfirmationBypass(input).diagnostics;
    expect(actual).toMatchObject([{ flowId: 'delivery' }, { flowId: 'delivery' }]);
  });

  it('loses two matches when only the successful endpoints of the skips are swapped', () => {
    const item = corpus.cases.find((item) => item.id === 'checkout-routes')!;
    const actual = replay(item)!;
    const labels = item.expected.labels;
    const skips = labels.filter((label) => label.code === 'prerequisite-skipped');
    expect(skips).toHaveLength(2);
    const [a, b] = skips;
    const swapped = labels.map((label) => {
      if (label === a) return { ...label, success: b!.success };
      if (label === b) return { ...label, success: a!.success };
      return label;
    });
    expect(score(actual, labels)).toEqual({ tp: 3, fp: 0, fn: 0, precision: 1, recall: 1 });
    expect(score(actual, swapped)).toEqual({
      tp: 1,
      fp: 2,
      fn: 2,
      precision: 1 / 3,
      recall: 1 / 3,
    });
    expect(score([...actual, actual[0]!], labels)).toEqual({
      tp: 3,
      fp: 1,
      fn: 0,
      precision: 3 / 4,
      recall: 1,
    });
  });
});
