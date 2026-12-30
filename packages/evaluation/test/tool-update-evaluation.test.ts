import { describe, expect, it } from 'vitest';
import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import {
  evaluateToolUpdate,
  type ToolInventory,
  type ToolEvaluation,
} from '../src/tool-update-evaluation.js';

const configuration = {
  mode: 'mock-default-v1',
  agent: 'mock-reviewer',
  agentVersion: '1.0.0',
  model: 'ctr-mock/heuristic-v1',
  preset: 'default',
  perCaseTimeoutMs: 10000,
  totalTimeoutMs: 60000,
} as const;
function receipt(id: string, precision: number, caseIds = ['case-a']): EvaluationReceipt {
  const truePositives = precision * 10;
  const falsePositives = 10 - truePositives;
  return {
    runId: id,
    baselineRunId: null,
    epoch: '1',
    results: caseIds.map((caseId) => ({
      caseId,
      caseDigest: 'c'.repeat(64),
      headDigest: 'e'.repeat(64),
      resultDigest: 'f'.repeat(64),
      status: 'completed',
      truePositives,
      falsePositives,
      falseNegatives: 10 - truePositives,
      blockingTruePositives: truePositives,
      blockingFalsePositives: falsePositives,
      expectedFindings: 10,
      actualFindings: truePositives + falsePositives,
      clean: false,
      falseBlock: false,
      inlineComments: truePositives + falsePositives,
      elapsedMs: 10,
      inputTokens: 1,
      outputTokens: 1,
    })),
    evidenceDigest: 'd'.repeat(64),
    replayed: false,
    corpusDigest: 'a'.repeat(64),
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/mock-default-v1',
      nodeVersion: 'v24',
      executableDigest: 'b'.repeat(64),
    },
    outcome: {
      status: 'completed',
      metrics: { precision, truePositives: precision * 100, falsePositives: 100 - precision * 100 },
    },
  } as unknown as EvaluationReceipt;
}
const before: ToolInventory = {
  schemaVersion: 1,
  tools: {
    alpha: { version: '1.0.0', normalizer: 'sarif' },
    beta: { version: '1.0.0', normalizer: 'junit' },
    removed: { version: '1.0.0', normalizer: 'sarif' },
  },
};
const after: ToolInventory = {
  schemaVersion: 1,
  tools: {
    added: { version: '1.0.0', normalizer: 'sarif' },
    beta: { version: '1.0.0', normalizer: 'sarif' },
    alpha: { version: '2.0.0', normalizer: 'sarif' },
  },
};
const policy = { version: 1, maxPrecisionDecline: 0.1 } as const;
function setup() {
  const evaluations: ToolEvaluation[] = ['alpha', 'beta', 'added', 'removed'].map((toolId) => ({
    toolId,
    baseline: receipt(`${toolId}-before`, 0.8),
    candidate: receipt(`${toolId}-after`, 0.7),
  }));
  const bindings = evaluations.map(({ toolId, baseline, candidate }) => ({
    toolId,
    baseline: {
      inventoryDigest: evaluationDocumentDigest(before),
      receiptDigest: evaluationDocumentDigest(baseline),
    },
    candidate: {
      inventoryDigest: evaluationDocumentDigest(after),
      receiptDigest: evaluationDocumentDigest(candidate),
    },
  }));
  return { before, after, evaluations, bindings, policy };
}
function rebind(s: ReturnType<typeof setup>, evaluations: ToolEvaluation[]) {
  return {
    ...s,
    evaluations,
    bindings: evaluations.map(({ toolId, baseline, candidate }) => ({
      toolId,
      baseline: {
        inventoryDigest: evaluationDocumentDigest(s.before),
        receiptDigest: evaluationDocumentDigest(baseline),
      },
      candidate: {
        inventoryDigest: evaluationDocumentDigest(s.after),
        receiptDigest: evaluationDocumentDigest(candidate),
      },
    })),
  };
}
describe('tool update evaluation', () => {
  it('compares every changed tool in deterministic order including additions and removals at the threshold', () => {
    const result = evaluateToolUpdate(setup());
    expect(result.status).toBe('passed');
    expect(result.changes.map((c) => [c.toolId, c.kind])).toEqual([
      ['added', 'added'],
      ['alpha', 'changed'],
      ['beta', 'changed'],
      ['removed', 'removed'],
    ]);
    expect(result.changes.every((c) => c.comparison?.status === 'passed')).toBe(true);
  });
  it('returns unchanged for identical inventories regardless of ordering', () => {
    expect(
      evaluateToolUpdate({
        ...setup(),
        after: { ...before, tools: Object.fromEntries(Object.entries(before.tools).reverse()) },
        evaluations: [],
        bindings: [],
      }).status,
    ).toBe('unchanged');
  });
  it('compares the same receipt references that were checked against the bindings', () => {
    const s = setup();
    const bad = receipt('bound-candidate', 0.6);
    let reads = 0;
    const evaluations = s.evaluations.map((e, i) =>
      i === 0
        ? {
            ...e,
            get candidate() {
              return reads++ === 0 ? bad : receipt('other', 0.8);
            },
          }
        : e,
    );
    const bindings = s.bindings.map((b, i) =>
      i === 0
        ? { ...b, candidate: { ...b.candidate, receiptDigest: evaluationDocumentDigest(bad) } }
        : b,
    );
    const result = evaluateToolUpdate({ ...s, evaluations, bindings });
    expect(result.status).toBe('failed');
    expect(result.changes.find((c) => c.toolId === 'alpha')?.comparison?.status).toBe('regressed');
    expect(reads).toBe(1);
  });
  it('handles inventories larger than the digest limit', () => {
    const large: ToolInventory = {
      schemaVersion: 1,
      tools: Object.fromEntries(
        Array.from({ length: 3000 }, (_, i) => [
          `tool-${i}`,
          { version: '1.0.0', normalizer: 'sarif' },
        ]),
      ),
    };
    expect(() => evaluationDocumentDigest(large)).toThrow();
    const input = { ...setup(), before: large, after: large };
    expect(evaluateToolUpdate(input)).toEqual({ status: 'unchanged', changes: [] });
    const changed = {
      ...large,
      tools: { ...large.tools, 'tool-0': { version: '2.0.0', normalizer: 'sarif' } },
    };
    expect(evaluateToolUpdate({ ...input, after: changed })).toEqual({
      status: 'failed',
      changes: [{ toolId: 'tool-0', kind: 'changed', comparison: null }],
    });
    expect(evaluateToolUpdate({ ...input, before: changed })).toEqual({
      status: 'failed',
      changes: [{ toolId: 'tool-0', kind: 'changed', comparison: null }],
    });
  });
  it('rejects missing, duplicated, or swapped independent bindings and missing evaluations', () => {
    const s = setup();
    expect(evaluateToolUpdate({ ...s, bindings: s.bindings.slice(1) }).status).not.toBe('passed');
    expect(
      evaluateToolUpdate({ ...s, policy: undefined as unknown as typeof policy }).status,
    ).not.toBe('passed');
    expect(evaluateToolUpdate({ ...s, evaluations: s.evaluations.slice(1) }).status).not.toBe(
      'passed',
    );
    expect(evaluateToolUpdate({ ...s, bindings: [...s.bindings, s.bindings[0]!] }).status).not.toBe(
      'passed',
    );
    const swapped = s.bindings.map((b, i) =>
      i === 0 ? { ...b, baseline: b.candidate, candidate: b.baseline } : b,
    );
    expect(evaluateToolUpdate({ ...s, bindings: swapped }).status).not.toBe('passed');
  });
  it('fails on regression, incomplete outcomes and mismatched corpus', () => {
    const s = setup();
    for (const candidate of [
      receipt('bad', 0.6),
      {
        ...s.evaluations[0]!.candidate,
        outcome: { status: 'incomplete', metrics: null },
      } as EvaluationReceipt,
      { ...s.evaluations[0]!.candidate, corpusDigest: 'c'.repeat(64) },
    ]) {
      const evaluations = s.evaluations.map((e, i) => (i === 0 ? { ...e, candidate } : e));
      const bindings = s.bindings.map((b, i) =>
        i === 0
          ? {
              ...b,
              candidate: { ...b.candidate, receiptDigest: evaluationDocumentDigest(candidate) },
            }
          : b,
      );
      expect(evaluateToolUpdate({ ...s, evaluations, bindings }).status).not.toBe('passed');
    }
  });
  it('requires nonempty unique case inventories with identical identities and expected metadata', () => {
    const s = setup();
    const baseline = {
      ...s.evaluations[0]!.baseline,
      results: [
        ...s.evaluations[0]!.baseline.results,
        { ...s.evaluations[0]!.baseline.results[0]!, caseId: 'case-b' },
      ],
    };
    const candidate = s.evaluations[0]!.candidate;
    const cases = baseline.results;
    const mutations: EvaluationReceipt[] = [
      { ...candidate, results: [] },
      { ...candidate, results: [cases[0]!, cases[0]!] },
      { ...candidate, results: [cases[0]!] },
      { ...candidate, results: [cases[0]!, { ...cases[1]!, caseId: 'substituted' }] },
      { ...candidate, results: [cases[0]!, { ...cases[1]!, caseId: 'relabeled' }] },
      {
        ...candidate,
        results: [{ ...cases[0]!, expectedFindings: 9 }, cases[1]!],
      },
      { ...candidate, results: [{ ...cases[0]!, clean: true }, cases[1]!] },
    ];
    for (const changedCandidate of mutations) {
      const evaluations = s.evaluations.map((pair, index) =>
        index === 0 ? { ...pair, baseline, candidate: changedCandidate } : pair,
      );
      const result = evaluateToolUpdate(rebind(s, evaluations));
      expect(result.changes.find(({ toolId }) => toolId === 'alpha')?.comparison).toBeNull();
      expect(result.status).toBe('failed');
    }
    const duplicateBaseline = { ...baseline, results: [cases[0]!, cases[0]!] };
    const evaluations = s.evaluations.map((pair, index) =>
      index === 0 ? { ...pair, baseline: duplicateBaseline } : pair,
    );
    expect(evaluateToolUpdate(rebind(s, evaluations)).status).toBe('failed');
  });
  it('compares case inventories by identity regardless of order and isolates a bad tool', () => {
    const s = setup();
    const makeCase = (caseId: string) => ({
      ...s.evaluations[0]!.baseline.results[0]!,
      caseId,
      caseDigest: caseId === 'one' ? '1'.repeat(64) : '2'.repeat(64),
      headDigest: caseId === 'one' ? '3'.repeat(64) : '4'.repeat(64),
    });
    const evaluations = s.evaluations.map((pair, index) => {
      const baseline = { ...pair.baseline, results: [makeCase('one'), makeCase('two')] };
      const candidate = {
        ...pair.candidate,
        results: [makeCase('two'), makeCase('one')],
      };
      return index === 0
        ? { ...pair, baseline, candidate: { ...candidate, results: [] } }
        : { ...pair, baseline, candidate };
    });
    const result = evaluateToolUpdate(rebind(s, evaluations));
    expect(result.status).toBe('failed');
    expect(result.changes.find(({ toolId }) => toolId === 'alpha')?.comparison).toBeNull();
    expect(result.changes.find(({ toolId }) => toolId === 'beta')?.comparison?.status).toBe(
      'passed',
    );
    expect(result.changes.find(({ toolId }) => toolId === 'added')?.comparison?.status).toBe(
      'passed',
    );
  });
  it('requires matching valid case and head digests while ignoring result digest changes', () => {
    const s = setup();
    const changes = [
      { caseDigest: '1'.repeat(64) },
      { headDigest: '2'.repeat(64) },
      { caseDigest: 'not-a-digest' },
      { headDigest: 'g'.repeat(64) },
    ];
    for (const change of changes) {
      const evaluations = s.evaluations.map((pair, index) =>
        index === 0
          ? {
              ...pair,
              candidate: {
                ...pair.candidate,
                results: [
                  {
                    ...pair.candidate.results[0]!,
                    ...change,
                  },
                ],
              },
            }
          : pair,
      );
      const result = evaluateToolUpdate(rebind(s, evaluations));
      expect(result.status).toBe('failed');
      expect(result.changes.find(({ toolId }) => toolId === 'alpha')?.comparison).toBeNull();
      expect(result.changes.find(({ toolId }) => toolId === 'beta')?.comparison?.status).toBe(
        'passed',
      );
    }

    const evaluations = s.evaluations.map((pair, index) =>
      index === 0
        ? {
            ...pair,
            candidate: {
              ...pair.candidate,
              results: [{ ...pair.candidate.results[0]!, resultDigest: '9'.repeat(64) }],
            },
          }
        : pair,
    );
    const result = evaluateToolUpdate(rebind(s, evaluations));
    expect(result.status).toBe('passed');
    expect(result.changes.find(({ toolId }) => toolId === 'alpha')?.comparison?.status).toBe(
      'passed',
    );
    expect(result.changes.find(({ toolId }) => toolId === 'beta')?.comparison?.status).toBe(
      'passed',
    );
  });
});
