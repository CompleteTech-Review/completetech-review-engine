import { describe, expect, it } from 'vitest';
import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import {
  evaluateToolUpdate,
  type ToolEvaluation,
  type ToolInventory,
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

function receipt(runId: string, precision: number, replayed = false): EvaluationReceipt {
  const truePositives = precision * 10;
  const falsePositives = 10 - truePositives;
  return {
    runId,
    baselineRunId: null,
    epoch: '1',
    results: [
      {
        caseId: 'case-a',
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
      },
    ],
    evidenceDigest: 'd'.repeat(64),
    replayed,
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
  tools: { alpha: { version: '1', normalizer: 'sarif' } },
};
const after: ToolInventory = {
  schemaVersion: 1,
  tools: { alpha: { version: '2', normalizer: 'sarif' } },
};
const policy = { version: 1, maxPrecisionDecline: 0.1 } as const;

function inputFor(evaluations: ToolEvaluation[]) {
  return {
    before,
    after,
    evaluations,
    bindings: evaluations.map(({ toolId, baseline, candidate }) => ({
      toolId,
      baseline: {
        inventoryDigest: evaluationDocumentDigest(before),
        receiptDigest: evaluationDocumentDigest(baseline),
      },
      candidate: {
        inventoryDigest: evaluationDocumentDigest(after),
        receiptDigest: evaluationDocumentDigest(candidate),
      },
    })),
    policy,
  };
}

describe('tool update run identity', () => {
  it('does not compare an identical receipt with itself', () => {
    const same = receipt('same-run', 0.8);
    const result = evaluateToolUpdate(
      inputFor([{ toolId: 'alpha', baseline: same, candidate: same }]),
    );

    expect(result.status).toBe('failed');
    expect(result.changes[0]?.comparison).toBeNull();
  });

  it('does not treat a replay flag change as a distinct evaluation run', () => {
    const baseline = receipt('same-run', 0.8);
    const replay = receipt('same-run', 0.8, true);
    const result = evaluateToolUpdate(inputFor([{ toolId: 'alpha', baseline, candidate: replay }]));

    expect(result.status).toBe('failed');
    expect(result.changes[0]?.comparison).toBeNull();
  });

  it('allows distinct runs with identical scores under the existing tolerance policy', () => {
    const result = evaluateToolUpdate(
      inputFor([
        {
          toolId: 'alpha',
          baseline: receipt('baseline-run', 0.8),
          candidate: receipt('candidate-run', 0.8),
        },
      ]),
    );

    expect(result.status).toBe('passed');
    expect(result.changes[0]?.comparison?.status).toBe('passed');
  });

  it('keeps a valid sibling comparison when another changed tool reuses its run identity', () => {
    const beforeInventory: ToolInventory = {
      schemaVersion: 1,
      tools: {
        alpha: { version: '1', normalizer: 'sarif' },
        beta: { version: '1', normalizer: 'sarif' },
      },
    };
    const afterInventory: ToolInventory = {
      schemaVersion: 1,
      tools: {
        alpha: { version: '2', normalizer: 'sarif' },
        beta: { version: '2', normalizer: 'sarif' },
      },
    };
    const evaluations: ToolEvaluation[] = [
      {
        toolId: 'alpha',
        baseline: receipt('alpha-same', 0.8),
        candidate: receipt('alpha-same', 0.8),
      },
      {
        toolId: 'beta',
        baseline: receipt('beta-before', 0.8),
        candidate: receipt('beta-after', 0.8),
      },
    ];
    const bindings = evaluations.map(({ toolId, baseline, candidate }) => ({
      toolId,
      baseline: {
        inventoryDigest: evaluationDocumentDigest(beforeInventory),
        receiptDigest: evaluationDocumentDigest(baseline),
      },
      candidate: {
        inventoryDigest: evaluationDocumentDigest(afterInventory),
        receiptDigest: evaluationDocumentDigest(candidate),
      },
    }));
    const result = evaluateToolUpdate({
      before: beforeInventory,
      after: afterInventory,
      evaluations,
      bindings,
      policy,
    });

    expect(result.status).toBe('failed');
    expect(result.changes.find(({ toolId }) => toolId === 'alpha')?.comparison).toBeNull();
    expect(result.changes.find(({ toolId }) => toolId === 'beta')?.comparison?.status).toBe(
      'passed',
    );
  });

  it('rejects blank run identities', () => {
    const result = evaluateToolUpdate(
      inputFor([
        {
          toolId: 'alpha',
          baseline: receipt('   ', 0.8),
          candidate: receipt('candidate-run', 0.8),
        },
      ]),
    );

    expect(result.status).toBe('failed');
    expect(result.changes[0]?.comparison).toBeNull();
  });
});
