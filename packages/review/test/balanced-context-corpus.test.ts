import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { executeWorkflowModelStep, type SyntheticTurnRequest } from '../src/workflow-model-step.js';
import { runBalancedWorkflowSmoke } from '../src/balanced-workflow-smoke.js';

const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-balanced-v1.json', import.meta.url),
    'utf8',
  ),
);
const baseDomain = 'ctr-shared-pr-context-v1\n';
const binding = {
  tenantId: 'tenant-balanced-corpus',
  runId: 'run-balanced-corpus',
  headSha: 'a'.repeat(40),
};
const model = { provider: 'fixture-provider', model: 'fixture-model', modelRevision: 'v1' };
const corpusCases = [
  {
    id: 'behavioral-lazy-loader',
    fixture: {
      revision: 'behavioral-intake-v1',
      diff: readFileSync(
        new URL('../../../fixtures/evaluation/behavioral-v1/change.diff', import.meta.url),
        'utf8',
      ),
    },
  },
  {
    id: 'markdown-list-spacing',
    fixture: {
      revision: 'markdown-intake-v1',
      diff: readFileSync(
        new URL('../../../fixtures/evaluation/markdown-v1/change.diff', import.meta.url),
        'utf8',
      ),
    },
  },
];

function baseFor(fixture: { revision: string; diff: string }) {
  const encodedContext = `${baseDomain}${JSON.stringify({
    formatVersion: 1,
    binding,
    captureContentHash: createHash('sha256').update(fixture.revision).digest('hex'),
    diff: fixture.diff,
    headFiles: [],
    auxiliary: { symbols: null, requirements: null, evidence: null },
  })}`;
  return {
    formatVersion: 1,
    encodedContext,
    byteLength: Buffer.byteLength(encodedContext),
    contextHash: createHash('sha256').update(encodedContext).digest('hex'),
  };
}

function decodeContext(encodedContext: string) {
  const domain = 'ctr-workflow-turn-context-v1\n';
  expect(encodedContext.startsWith(domain)).toBe(true);
  return JSON.parse(encodedContext.slice(domain.length)) as {
    mode: string;
    base: string;
    transcript?: { role: 'user' | 'assistant'; content: string }[];
  };
}

function outputFor(request: SyntheticTurnRequest) {
  return {
    binding: request.binding,
    nodeId: request.nodeId,
    model: request.model,
    output: `${request.nodeId} exchange for ${request.binding.runId}`,
    outputTokens: 7,
    costMicrousd: 11,
  };
}

describe('Balanced workflow context corpus replay', () => {
  it.each(
    corpusCases.flatMap((entry) => [
      { ...entry, verify: false },
      { ...entry, verify: true },
    ]),
  )('$id uses fresh standard context and verify=$verify', async ({ id, fixture, verify }) => {
    const standardExchange = `${id}: standard transcript`;
    const verifierExchange = `${id}: verifier transcript`;
    const seen: SyntheticTurnRequest[] = [];
    const result = await runBalancedWorkflowSmoke(document, fixture, {
      standard: async ({ nodeId }) => {
        const outcome = await executeWorkflowModelStep(
          {
            node: documentNode(nodeId),
            binding,
            base: baseFor(fixture),
            budgetBytes: 32_000,
            deadline: Date.now() + 5_000,
          },
          async (request) => {
            seen.push(request);
            expect(decodeContext(request.context.encodedContext).mode).toBe('fresh');
            return { ...outputFor(request), output: standardExchange };
          },
        );
        return `${outcome.nodeId}: ${standardExchange}`;
      },
      decide: async () => verify,
      verification: async ({ nodeId, standardResult }) => {
        const outcome = await executeWorkflowModelStep(
          {
            node: documentNode(nodeId),
            binding,
            base: baseFor(fixture),
            prior: {
              binding,
              turnId: 'standard',
              model,
              transcript: [{ role: 'assistant', content: standardResult }],
            },
            budgetBytes: 32_000,
            deadline: Date.now() + 5_000,
          },
          async (request) => {
            seen.push(request);
            const decoded = decodeContext(request.context.encodedContext);
            expect(decoded.mode).toBe('continued');
            expect(decoded.transcript).toEqual([{ role: 'assistant', content: standardResult }]);
            expect(decoded.transcript?.some((turn) => turn.content.includes('other case'))).toBe(
              false,
            );
            return { ...outputFor(request), output: verifierExchange };
          },
        );
        return `${outcome.nodeId}: ${verifierExchange}`;
      },
    });

    expect(result.status).toBe('completed');
    const expectedNodes = verify
      ? ['start', 'standard', 'verify', 'finish']
      : ['start', 'standard', 'finish'];
    expect(result.trace.map((record) => record.nodeId)).toEqual(expectedNodes);
    expect(result.trace.every((record) => record.status === 'succeeded')).toBe(true);
    expect(result.replay).toEqual({
      ready: [],
      waiting: [],
      prevented: [],
      completed: [...expectedNodes].sort(),
    });
    expect(seen.map((request) => request.nodeId)).toEqual(
      verify ? ['standard', 'verify'] : ['standard'],
    );
    const standardPayload = decodeContext(seen[0]!.context.encodedContext);
    expect(standardPayload.mode).toBe('fresh');
    expect(JSON.parse(standardPayload.base.slice(baseDomain.length)).diff).toBe(fixture.diff);
    expect(standardPayload).not.toHaveProperty('transcript');
  });

  it('records a rejected verifier against the selected graph and prevents finish', async () => {
    const fixture = corpusCases[0]!.fixture;
    const result = await runBalancedWorkflowSmoke(document, fixture, {
      standard: async () => 'standard exchange',
      decide: async () => true,
      verification: async ({ nodeId, standardResult }) => {
        await executeWorkflowModelStep(
          {
            node: documentNode(nodeId),
            binding,
            base: baseFor(fixture),
            prior: {
              binding,
              turnId: 'standard',
              model,
              transcript: [{ role: 'assistant', content: standardResult }],
            },
            budgetBytes: 32_000,
            deadline: Date.now() + 5_000,
          },
          async () => {
            throw new Error('synthetic verifier rejected');
          },
        );
        return 'unreachable';
      },
    });
    expect(result.status).toBe('failed');
    expect(result.trace).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'standard', status: 'succeeded' },
      { nodeId: 'verify', status: 'failed' },
    ]);
    expect(result.replay).toEqual({
      ready: [],
      waiting: [],
      prevented: ['finish'],
      completed: ['standard', 'start', 'verify'],
    });
  });

  it('rejects a mismatched predecessor identity before executor invocation', async () => {
    const node = documentNode('verify');
    const execute = async () => {
      throw new Error('executor must not run');
    };
    await expect(
      executeWorkflowModelStep(
        {
          node,
          binding,
          base: baseFor(corpusCases[0]!.fixture),
          prior: {
            binding,
            turnId: 'another-case-standard',
            model,
            transcript: [{ role: 'assistant', content: 'wrong predecessor' }],
          },
          budgetBytes: 32_000,
          deadline: Date.now() + 5_000,
        },
        execute,
      ),
    ).rejects.toThrow('predecessor_mismatch');
  });
});

function documentNode(id: string): unknown {
  const nodes = (document as { nodes: unknown[] }).nodes;
  const node = nodes.find((candidate) => (candidate as { id: string }).id === id);
  if (!node) throw new Error(`missing workflow node: ${id}`);
  return node;
}
