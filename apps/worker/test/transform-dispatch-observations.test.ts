import { describe, expect, it } from 'vitest';
import {
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowNode,
} from '@ctr/core';
import { transformWorkflowContext } from '@ctr/review';
import { dispatchWorkflowNodeWithObservation } from '../src/workflow-stage-observations.js';
import type { WorkflowNodeDispatchInput } from '../src/workflow-node-dispatch.js';

const digest = 'a'.repeat(64);
const binding = { tenantId: 'tenant-test', runId: 'run-test', headSha: 'b'.repeat(40) };
const run = { tenantId: binding.tenantId, runId: binding.runId };
const event = { type: 'pull_request' as const, admitted: true as const };
const graph = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'transform-dispatch-observations',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'redact',
      type: 'context_transform',
      dependsOn: ['start'],
      config: { transform: 'redact', maxCharacters: 100 },
    },
    {
      id: 'truncate',
      type: 'context_transform',
      dependsOn: ['redact'],
      config: { transform: 'truncate', maxCharacters: 5 },
    },
    { id: 'finish', type: 'finish', dependsOn: ['truncate'], config: {} },
  ],
});
const records = (...items: WorkflowCompletionLedger['records']): WorkflowCompletionLedger => ({
  key: graph.key,
  version: graph.version,
  contentDigest: digest,
  records: items,
});
const copyOutput = (value: unknown): unknown => structuredClone(value);
const clock = (...values: number[]) => {
  let index = 0;
  return () => {
    const value = values[index++];
    if (value === undefined) throw new Error('clock exhausted');
    return value;
  };
};
const baseInput = (
  nodeId: string,
  completion: WorkflowCompletionLedger['records'],
  outputs: Readonly<Record<string, unknown>>,
): WorkflowNodeDispatchInput => ({
  document: graph,
  contentDigest: digest,
  ledger: records(...completion),
  nodeId,
  event,
  outputs,
  copyOutput,
});

describe('context transform dispatch observations', () => {
  it('runs redact then truncate, observes only metadata, and resumes from the completed redact step', async () => {
    const startOutput = { content: 'secret🐈tail' };
    const startRecord = { nodeId: 'start', status: 'succeeded' as const };
    const first = await dispatchWorkflowNodeWithObservation(
      {
        ...baseInput('redact', [startRecord], {
          start: startOutput,
          unrelated: 'not a dependency',
        }),
        handlers: {
          context_transform: ({ node, dependencies }) => {
            expect(Object.keys(dependencies)).toEqual(['start']);
            return transformWorkflowContext(
              { binding, node, source: { binding, nodeId: 'start', content: startOutput.content } },
              (content) => content.replace('secret', 'safe'),
            );
          },
        },
      },
      run,
      clock(10, 11),
    );
    expect(first.result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    expect(first.observation).toMatchObject({ node: { id: 'redact', type: 'context_transform' } });
    if (first.result.kind !== 'executed' || first.result.outcome !== 'succeeded') {
      throw new Error('redact did not execute');
    }
    const firstRecord = first.result.record;
    const firstOutput = first.result.output as ReturnType<typeof transformWorkflowContext>;
    expect(firstOutput.content).toBe('safe🐈tail');
    expect(firstOutput.metadata.binding).toEqual(binding);

    const secondInput = (priorOutput: unknown) => ({
      ...baseInput('truncate', [startRecord, firstRecord], {
        start: startOutput,
        redact: priorOutput,
        unrelated: 'not a dependency',
      }),
      handlers: {
        context_transform: ({
          node,
          dependencies,
        }: {
          node: Extract<WorkflowNode, { type: 'context_transform' }>;
          dependencies: Readonly<Record<string, unknown>>;
        }) => {
          expect(Object.keys(dependencies)).toEqual(['redact']);
          const predecessor = dependencies.redact as ReturnType<typeof transformWorkflowContext>;
          return transformWorkflowContext({
            binding,
            node,
            source: { binding, nodeId: 'redact', content: predecessor.content },
          });
        },
      },
    });
    const second = await dispatchWorkflowNodeWithObservation(
      secondInput(firstOutput),
      run,
      clock(20, 21),
    );
    expect(second.result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    expect(second.observation).toMatchObject({
      node: { id: 'truncate', type: 'context_transform' },
    });
    if (second.result.kind !== 'executed' || second.result.outcome !== 'succeeded') {
      throw new Error('truncate did not execute');
    }
    const finalOutput = second.result.output as ReturnType<typeof transformWorkflowContext>;
    expect(finalOutput.content).toBe('safe');
    expect(finalOutput.metadata).toMatchObject({
      binding,
      nodeId: 'truncate',
      predecessorId: 'redact',
      omitted: true,
      byteLength: 4,
    });

    const resumed = await dispatchWorkflowNodeWithObservation(
      secondInput(firstOutput),
      run,
      clock(30, 31),
    );
    if (resumed.result.kind !== 'executed' || resumed.result.outcome !== 'succeeded') {
      throw new Error('resumed truncate did not execute');
    }
    expect(resumed.result).toEqual(second.result);
    expect(resumed.observation).toEqual({
      ...second.observation,
      startedAt: 30,
      finishedAt: 31,
    });
    expect(finalOutput).toEqual(resumed.result.output);
    expect([first.observation, second.observation]).toHaveLength(2);
    expect([first.observation, resumed.observation]).toHaveLength(2);
    expect(JSON.stringify([first.observation, second.observation])).not.toContain('secret🐈tail');
    expect(JSON.stringify([first.observation, second.observation])).not.toContain('safe🐈tail');
  });

  it('records a throwing redactor without content and prevents its successor', async () => {
    const startRecord = { nodeId: 'start', status: 'succeeded' as const };
    const failed = await dispatchWorkflowNodeWithObservation(
      {
        ...baseInput('redact', [startRecord], { start: { content: 'private text' } }),
        handlers: {
          context_transform: ({ node }) =>
            transformWorkflowContext(
              { binding, node, source: { binding, nodeId: 'start', content: 'private text' } },
              () => {
                throw new Error('private text');
              },
            ),
        },
      },
      run,
      clock(40, 41),
    );
    expect(failed.result).toMatchObject({
      kind: 'executed',
      outcome: 'handler_failed',
      record: { nodeId: 'redact', status: 'failed' },
    });
    expect(failed.observation).toMatchObject({
      node: { id: 'redact', type: 'context_transform' },
      status: 'failed',
    });
    expect(JSON.stringify(failed.observation)).not.toContain('private text');
    await expect(
      dispatchWorkflowNodeWithObservation(
        baseInput('truncate', [startRecord, { nodeId: 'redact', status: 'failed' }], {}),
        run,
        clock(50),
      ),
    ).rejects.toThrow();
  });
});
