import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';
import { createScannerSpecialistHandlers } from '../src/scanner-specialist-dispatch.js';

const head = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const graph = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'offline',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'scan',
      type: 'shared_scanner',
      dependsOn: ['start'],
      config: { scanner: 'scan-tool', timeoutMs: 30, maxCostMicrousd: 100 },
    },
    {
      id: 'review',
      type: 'specialist_agent',
      dependsOn: ['scan'],
      config: { agent: 'agent-one', manifestVersion: '1.0.0', timeoutMs: 30, maxCostMicrousd: 200 },
    },
    { id: 'finish', type: 'finish', dependsOn: ['review'], config: {} },
  ],
});
const inventory = {
  scanners: [{ key: 'scan-tool' }],
  agents: [{ key: 'agent-one', manifestVersion: '1.0.0' }],
};
const scanResult = { scanner: 'scan-tool', head, data: { artifact: 'private artifact' } };
const reviewResult = {
  agent: 'agent-one',
  manifestVersion: '1.0.0',
  head,
  data: { prompt: 'private prompt' },
};
const base = (
  records: WorkflowCompletionLedger['records'],
  nodeId: string,
  outputs: Record<string, unknown>,
  handlers: ReturnType<typeof createScannerSpecialistHandlers>,
) => ({
  document: graph,
  contentDigest: digest,
  ledger: { key: graph.key, version: graph.version, contentDigest: digest, records },
  nodeId,
  event: { type: 'pull_request' as const, admitted: true as const },
  outputs,
  copyOutput: structuredClone,
  handlers,
});
const start = { nodeId: 'start', status: 'succeeded' as const };

describe('scanner and specialist handlers', () => {
  it('hands a pinned scanner result to the exact specialist and replays without invoking again', async () => {
    const scan = vi.fn().mockResolvedValue(scanResult);
    const review = vi.fn().mockResolvedValue(reviewResult);
    const handlers = createScannerSpecialistHandlers({ head, inventory, scan, review });
    const s = await dispatchWorkflowNode(base([start], 'scan', { start: 'input' }, handlers));
    expect(s).toEqual({
      kind: 'executed',
      record: { nodeId: 'scan', status: 'succeeded' },
      outcome: 'succeeded',
      output: scanResult,
    });
    if (s.kind !== 'executed' || s.outcome !== 'succeeded') throw new Error('scan failed');
    expect(scan).toHaveBeenCalledWith(
      expect.objectContaining({
        scanner: 'scan-tool',
        head,
        timeoutMs: 30,
        maxCostMicrousd: 100,
        dependencies: { start: 'input' },
        signal: expect.any(AbortSignal),
      }),
    );
    const r = await dispatchWorkflowNode(
      base([start, s.record], 'review', { scan: s.output }, handlers),
    );
    expect(r).toEqual({
      kind: 'executed',
      record: { nodeId: 'review', status: 'succeeded' },
      outcome: 'succeeded',
      output: reviewResult,
    });
    expect(review).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: 'agent-one',
        manifestVersion: '1.0.0',
        head,
        timeoutMs: 30,
        maxCostMicrousd: 200,
        dependencies: { scan: scanResult },
        signal: expect.any(AbortSignal),
      }),
    );
    if (r.kind !== 'executed') throw new Error('review failed');
    expect(JSON.stringify([s.record, r.record])).not.toMatch(/artifact|prompt/);
    expect(
      await dispatchWorkflowNode(base([start, s.record, r.record], 'review', {}, handlers)),
    ).toEqual({ kind: 'already_completed', nodeId: 'review' });
    expect(review).toHaveBeenCalledTimes(1);
  });
  it.each([
    { scanners: [], agents: inventory.agents },
    { scanners: [inventory.scanners[0]!, inventory.scanners[0]!], agents: inventory.agents },
  ])('denies missing or ambiguous scanners without invoking work', async (denied) => {
    const scan = vi.fn();
    const review = vi.fn();
    const result = await dispatchWorkflowNode(
      base(
        [start],
        'scan',
        { start: 1 },
        createScannerSpecialistHandlers({ head, inventory: denied, scan, review }),
      ),
    );
    expect(result).toMatchObject({ outcome: 'handler_failed', record: { status: 'failed' } });
    expect(scan).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
  });
  it.each([
    [[]],
    [[{ key: 'agent-one', manifestVersion: '2.0.0' }]],
    [[inventory.agents[0]!, inventory.agents[0]!]],
  ])('denies missing, newer or ambiguous agent version', async (agents) => {
    const review = vi.fn();
    const scan = vi.fn();
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory: { ...inventory, agents },
      scan,
      review,
    });
    const result = await dispatchWorkflowNode(
      base(
        [start, { nodeId: 'scan', status: 'succeeded' }],
        'review',
        { scan: scanResult },
        handlers,
      ),
    );
    expect(result).toMatchObject({ outcome: 'handler_failed' });
    expect(review).not.toHaveBeenCalled();
  });
  it.each(['scan', 'review'] as const)(
    'rejects mismatched result identity for %s',
    async (target) => {
      const scan = vi.fn().mockResolvedValue({ ...scanResult, head: 'c'.repeat(40) });
      const review = vi.fn().mockResolvedValue({ ...reviewResult, manifestVersion: '2.0.0' });
      const handlers = createScannerSpecialistHandlers({ head, inventory, scan, review });
      const records =
        target === 'scan' ? [start] : [start, { nodeId: 'scan', status: 'succeeded' as const }];
      const result = await dispatchWorkflowNode(
        base(records, target, target === 'scan' ? { start: 1 } : { scan: scanResult }, handlers),
      );
      expect(result).toEqual({
        kind: 'executed',
        record: { nodeId: target, status: 'failed' },
        outcome: 'handler_failed',
      });
    },
  );
  it.each([
    ['scan', { ...scanResult, scanner: 'other' }],
    ['review', { ...reviewResult, agent: 'other' }],
    ['review', { ...reviewResult, head: 'c'.repeat(40) }],
    ['scan', undefined],
  ] as const)('rejects invalid %s result identity', async (target, invalid) => {
    const scan = vi.fn().mockResolvedValue(target === 'scan' ? invalid : scanResult);
    const review = vi.fn().mockResolvedValue(target === 'review' ? invalid : reviewResult);
    const handlers = createScannerSpecialistHandlers({ head, inventory, scan, review });
    const records =
      target === 'scan' ? [start] : [start, { nodeId: 'scan', status: 'succeeded' as const }];
    const result = await dispatchWorkflowNode(
      base(records, target, target === 'scan' ? { start: 1 } : { scan: scanResult }, handlers),
    );
    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: target, status: 'failed' },
      outcome: 'handler_failed',
    });
  });
  it.each(['scan', 'review'] as const)(
    'rejects a %s head getter without letting it alter a checked field',
    async (target) => {
      const scan = { ...scanResult };
      const review = { ...reviewResult };
      const get = vi.fn(() => {
        scan.scanner = 'other';
        review.manifestVersion = '2.0.0';
        return head;
      });
      Object.defineProperty(target === 'scan' ? scan : review, 'head', { get });
      const handlers = createScannerSpecialistHandlers({
        head,
        inventory,
        scan: () => scan,
        review: () => review,
      });
      const records =
        target === 'scan' ? [start] : [start, { nodeId: 'scan', status: 'succeeded' as const }];
      const result = await dispatchWorkflowNode(
        base(records, target, target === 'scan' ? { start: 1 } : { scan: scanResult }, handlers),
      );
      expect(result).toStrictEqual({
        kind: 'executed',
        record: { nodeId: target, status: 'failed' },
        outcome: 'handler_failed',
      });
      expect(get).not.toHaveBeenCalled();
    },
  );
  it('keeps the accepted identity and payload independent of later operation mutations', async () => {
    const source = structuredClone(scanResult);
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory,
      scan: () => source,
      review: vi.fn(),
    });
    const result = await dispatchWorkflowNode(base([start], 'scan', { start: 1 }, handlers));
    source.scanner = 'other';
    source.data.artifact = 'changed';
    expect(result).toMatchObject({ outcome: 'succeeded', output: scanResult });
  });
  it('checks the snapshot when copying the payload changes the head', async () => {
    const source = {
      get data() {
        this.head = 'c'.repeat(40);
        return scanResult.data;
      },
      scanner: scanResult.scanner,
      head,
    };
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory,
      scan: () => source,
      review: vi.fn(),
    });
    const result = await dispatchWorkflowNode(base([start], 'scan', { start: 1 }, handlers));
    expect(result).toMatchObject({ outcome: 'handler_failed' });
    expect(result).not.toHaveProperty('output');
  });
  it('records operation rejection without exposing its error', async () => {
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory,
      scan: vi.fn().mockRejectedValue(new Error('private artifact')),
      review: vi.fn(),
    });
    expect(await dispatchWorkflowNode(base([start], 'scan', { start: 1 }, handlers))).toEqual({
      kind: 'executed',
      record: { nodeId: 'scan', status: 'failed' },
      outcome: 'handler_failed',
    });
  });
  it('times out and aborts a nonresponsive operation', async () => {
    let signal: AbortSignal | undefined;
    const scan = vi.fn(({ signal: s }: { signal: AbortSignal }) => {
      signal = s;
      return new Promise<never>(() => {});
    });
    const result = await dispatchWorkflowNode(
      base(
        [start],
        'scan',
        { start: 1 },
        createScannerSpecialistHandlers({ head, inventory, scan, review: vi.fn() }),
      ),
    );
    expect(result).toMatchObject({ outcome: 'handler_failed' });
    expect(signal?.aborted).toBe(true);
  });
  it.each(['scan', 'review'] as const)(
    'does not start %s when its deadline expires while queued',
    async (target) => {
      const scan = vi.fn().mockResolvedValue(scanResult);
      const review = vi.fn().mockResolvedValue(reviewResult);
      const handlers = createScannerSpecialistHandlers({ head, inventory, scan, review });
      const records =
        target === 'scan' ? [start] : [start, { nodeId: 'scan', status: 'succeeded' as const }];
      const pending = dispatchWorkflowNode(
        base(records, target, target === 'scan' ? { start: 1 } : { scan: scanResult }, handlers),
      );
      const end = performance.now() + 60;
      while (performance.now() < end) {
        // Block the queued operation and timeout until after the deadline.
      }
      expect(await pending).toEqual({
        kind: 'executed',
        record: { nodeId: target, status: 'failed' },
        outcome: 'handler_failed',
      });
      expect(scan).not.toHaveBeenCalled();
      expect(review).not.toHaveBeenCalled();
    },
  );
  it.each(['scan', 'review'] as const)(
    'rejects a late synchronous %s result and aborts its signal',
    async (target) => {
      let operationSignal: AbortSignal | undefined;
      const work = ({ signal }: { signal: AbortSignal }) => {
        operationSignal = signal;
        const end = performance.now() + 60;
        while (performance.now() < end) {
          // Keep the event loop busy past the deadline, before the timer can run.
        }
        return target === 'scan' ? scanResult : reviewResult;
      };
      const handlers = createScannerSpecialistHandlers({
        head,
        inventory,
        scan: work,
        review: work,
      });
      const records =
        target === 'scan' ? [start] : [start, { nodeId: 'scan', status: 'succeeded' as const }];
      const result = await dispatchWorkflowNode(
        base(records, target, target === 'scan' ? { start: 1 } : { scan: scanResult }, handlers),
      );
      expect(result).toEqual({
        kind: 'executed',
        record: { nodeId: target, status: 'failed' },
        outcome: 'handler_failed',
      });
      expect(operationSignal?.aborted).toBe(true);
    },
  );
  it.each([
    ['scan', 'after return'],
    ['review', 'after return'],
    ['scan', 'after race settlement'],
    ['review', 'after race settlement'],
  ] as const)('discards an immediate %s result when cancelled %s', async (target, timing) => {
    const controller = new AbortController();
    let operationSignal: AbortSignal | undefined;
    const work = ({ signal }: { signal: AbortSignal }) => {
      operationSignal = signal;
      return target === 'scan' ? scanResult : reviewResult;
    };
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory,
      scan: work,
      review: work,
      signal: controller.signal,
    });
    const records =
      target === 'scan' ? [start] : [start, { nodeId: 'scan', status: 'succeeded' as const }];
    const pending = dispatchWorkflowNode(
      base(records, target, target === 'scan' ? { start: 1 } : { scan: scanResult }, handlers),
    );
    // Let work return and queue its fulfillment before cancelling.
    await Promise.resolve();
    if (timing === 'after race settlement') {
      // Let the race settle and its first continuation run before acceptance.
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(operationSignal?.aborted).toBe(false);
    controller.abort();
    expect(operationSignal?.aborted).toBe(true);
    expect(await pending).toEqual({
      kind: 'executed',
      record: { nodeId: target, status: 'failed' },
      outcome: 'handler_failed',
    });
  });
  it.each(['scan', 'review'] as const)(
    'discards a %s result when snapshotting runs past the deadline',
    async (target) => {
      const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
      try {
        let operationSignal: AbortSignal | undefined;
        const work = ({ signal }: { signal: AbortSignal }) => {
          operationSignal = signal;
          return {
            ...(target === 'scan' ? scanResult : reviewResult),
            get data() {
              clock.mockReturnValue(31);
              return {};
            },
          };
        };
        const handlers = createScannerSpecialistHandlers({
          head,
          inventory,
          scan: work,
          review: work,
        });
        const records =
          target === 'scan' ? [start] : [start, { nodeId: 'scan', status: 'succeeded' as const }];
        const result = await dispatchWorkflowNode(
          base(records, target, target === 'scan' ? { start: 1 } : { scan: scanResult }, handlers),
        );
        expect(result).toEqual({
          kind: 'executed',
          record: { nodeId: target, status: 'failed' },
          outcome: 'handler_failed',
        });
        expect(operationSignal?.aborted).toBe(true);
      } finally {
        clock.mockRestore();
      }
    },
  );
  it.each([
    ['scan', 'queued'],
    ['review', 'queued'],
    ['scan', 'pending'],
    ['review', 'pending'],
  ] as const)('cancels %s while %s despite stopped abort propagation', async (target, timing) => {
    const controller = new AbortController();
    controller.signal.addEventListener('abort', (event) => event.stopImmediatePropagation());
    let operationSignal: AbortSignal | undefined;
    const work = vi.fn(async ({ signal }: { signal: AbortSignal }) => {
      operationSignal = signal;
      await Promise.resolve();
      return target === 'scan' ? scanResult : reviewResult;
    });
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory,
      scan: work,
      review: work,
      signal: controller.signal,
    });
    const records =
      target === 'scan' ? [start] : [start, { nodeId: 'scan', status: 'succeeded' as const }];
    const pending = dispatchWorkflowNode(
      base(records, target, target === 'scan' ? { start: 1 } : { scan: scanResult }, handlers),
    );
    if (timing === 'pending') {
      await Promise.resolve();
      expect(operationSignal?.aborted).toBe(false);
    }
    controller.abort();
    if (timing === 'pending') expect(operationSignal?.aborted).toBe(true);
    expect(await pending).toStrictEqual({
      kind: 'executed',
      record: { nodeId: target, status: 'failed' },
      outcome: 'handler_failed',
    });
    if (timing === 'queued') expect(work).not.toHaveBeenCalled();
  });
  it('cancels in-flight work and refuses work already cancelled', async () => {
    const controller = new AbortController();
    let operationSignal: AbortSignal | undefined;
    const scan = vi.fn(({ signal }: { signal: AbortSignal }) => {
      operationSignal = signal;
      return new Promise<never>(() => {});
    });
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory,
      scan,
      review: vi.fn(),
      signal: controller.signal,
    });
    const pending = dispatchWorkflowNode(base([start], 'scan', { start: 1 }, handlers));
    await Promise.resolve();
    controller.abort();
    expect(await pending).toMatchObject({ outcome: 'handler_failed' });
    expect(operationSignal?.aborted).toBe(true);
    await dispatchWorkflowNode(base([start], 'scan', { start: 1 }, handlers));
    expect(scan).toHaveBeenCalledTimes(1);
  });
});
