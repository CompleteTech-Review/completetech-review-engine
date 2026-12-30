import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type Finding, type WorkflowCompletionLedger } from '@ctr/core';
import { createScannerSpecialistHandlers } from '../src/scanner-specialist-dispatch.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const document = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../docs/examples/workflow-fast-v1.json', import.meta.url), 'utf8'),
  ),
);
const digest = 'b'.repeat(64);
const head = 'a'.repeat(40);
const inventory = {
  scanners: [{ key: 'fixture-scanner' }],
  agents: [{ key: 'fixture-specialist', manifestVersion: '1.0.0' }],
};
const fixtures = [
  { name: 'clean', findings: [] as Finding[] },
  {
    name: 'finding',
    findings: [
      {
        id: 'unsafe-default',
        fingerprint: 'fixture-unsafe-default',
        agentId: 'fixture-specialist',
        title: 'Unsafe default',
        body: 'A concise synthetic change enables an unsafe default.',
        severity: 'medium' as const,
        evidenceLevel: 'static_tool' as const,
        confidence: 0.9,
        file: 'src/config.ts',
        line: 3,
        status: 'open' as const,
        headSha: head,
      },
    ],
  },
];
const copyOutput = (value: unknown): unknown => deserialize(serialize(value));
const event = { type: 'pull_request' as const, admitted: true as const };
const emptyLedger = (): WorkflowCompletionLedger => ({
  key: document.key,
  version: document.version,
  contentDigest: digest,
  records: [],
});

describe('Fast workflow dispatch corpus', () => {
  it.each(fixtures)(
    'executes $name through finish with pinned targeted review only',
    async (fixture) => {
      const records: WorkflowCompletionLedger['records'] = [];
      const outputs: Record<string, unknown> = {};
      const route = vi.fn(({ preset }: { preset: string }) => ({
        preset,
        target: 'fixture-specialist',
      }));
      const scan = vi.fn();
      const review = vi.fn(
        ({
          agent,
          manifestVersion,
          head: actualHead,
        }: {
          agent: string;
          manifestVersion: string;
          head: string;
        }) => {
          expect(actualHead).toBe(head);
          return { agent, manifestVersion, head: actualHead, findings: fixture.findings };
        },
      );
      const finish = vi.fn(
        ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) =>
          dependencies['targeted-review'],
      );
      const handlers = createScannerSpecialistHandlers({ head, inventory, scan, review });
      const dispatch = (nodeId: string) =>
        dispatchWorkflowNode({
          document,
          contentDigest: digest,
          ledger: { ...emptyLedger(), records },
          nodeId,
          event,
          outputs,
          copyOutput,
          router: route,
          handlers: { ...handlers, finish },
        });

      for (const nodeId of ['start', 'route', 'targeted-review', 'finish']) {
        const result = await dispatch(nodeId);
        expect(result).toMatchObject({
          kind: 'executed',
          record: { nodeId, status: 'succeeded' },
          outcome: 'succeeded',
        });
        if (result.kind !== 'executed' || result.outcome !== 'succeeded')
          throw new Error(`Fast node ${nodeId} did not succeed`);
        records.push(result.record);
        outputs[nodeId] = result.output;
        if (nodeId === 'targeted-review') {
          expect(await dispatch(nodeId)).toEqual({ kind: 'already_completed', nodeId });
          expect(review).toHaveBeenCalledOnce();
        }
      }

      expect(document.key).toBe('fixture-fast');
      expect(document.version).toBe(1);
      expect(route).toHaveBeenCalledOnce();
      expect(route).toHaveBeenCalledWith({
        preset: 'fixture-fast',
        dependencies: { start: { type: 'pull_request', admitted: true } },
      });
      expect(review).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          agent: 'fixture-specialist',
          manifestVersion: '1.0.0',
          head,
          timeoutMs: 30000,
          maxCostMicrousd: 100000,
          dependencies: { route: outputs.route },
          signal: expect.any(AbortSignal),
        }),
      );
      expect(scan).not.toHaveBeenCalled();
      expect(finish).toHaveBeenCalledOnce();
      expect(outputs.finish).toEqual(outputs['targeted-review']);
    },
  );

  it.each([
    { name: 'unavailable inventory', inventory: { scanners: [], agents: [] }, fail: false },
    { name: 'failed specialist execution', inventory, fail: true },
  ])('does not let finish succeed after $name', async ({ inventory: available, fail }) => {
    const records: WorkflowCompletionLedger['records'] = [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'route', status: 'succeeded' },
    ];
    const outputs = {
      start: { type: 'pull_request', admitted: true },
      route: { target: 'fixture-specialist' },
    };
    const review = vi.fn(() => {
      if (fail) throw new Error('synthetic specialist failure');
      return { agent: 'fixture-specialist', manifestVersion: '1.0.0', head, findings: [] };
    });
    const finish = vi.fn();
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory: available,
      scan: vi.fn(),
      review,
    });
    const base = {
      document,
      contentDigest: digest,
      event,
      outputs,
      copyOutput,
      handlers: { ...handlers, finish },
    };
    const specialist = await dispatchWorkflowNode({
      ...base,
      ledger: { ...emptyLedger(), records },
      nodeId: 'targeted-review',
    });
    expect(specialist).toMatchObject({
      kind: 'executed',
      outcome: 'handler_failed',
      record: { nodeId: 'targeted-review', status: 'failed' },
    });
    if (specialist.kind !== 'executed') throw new Error('specialist was not attempted');
    await expect(
      dispatchWorkflowNode({
        ...base,
        ledger: { ...emptyLedger(), records: [...records, specialist.record] },
        nodeId: 'finish',
      }),
    ).rejects.toThrow();
    expect(finish).not.toHaveBeenCalled();
    expect(review).toHaveBeenCalledTimes(fail ? 1 : 0);
  });
});
