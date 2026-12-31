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
const detach = <T>(value: T): T => deserialize(serialize(value)) as T;
const event = { type: 'pull_request' as const, admitted: true as const };
const emptyLedger = (): WorkflowCompletionLedger => ({
  key: document.key,
  version: document.version,
  contentDigest: digest,
  records: [],
});

function fixtureRun(findings: Finding[]) {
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
    }) => ({ agent, manifestVersion, head: actualHead, findings }),
  );
  const finish = vi.fn(
    ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) =>
      dependencies['targeted-review'],
  );
  const handlers = createScannerSpecialistHandlers({ head, inventory, scan, review });
  const dispatch = (
    nodeId: string,
    records: WorkflowCompletionLedger['records'],
    outputs: Readonly<Record<string, unknown>>,
    contentDigest = digest,
  ) =>
    dispatchWorkflowNode({
      document,
      contentDigest,
      ledger: { ...emptyLedger(), records },
      nodeId,
      event,
      outputs,
      copyOutput,
      router: route,
      handlers: { ...handlers, finish },
    });
  return { route, scan, review, finish, dispatch };
}

type Snapshot = {
  records: WorkflowCompletionLedger['records'];
  outputs: Record<string, unknown>;
};

function committed(records: WorkflowCompletionLedger['records'], outputs: Record<string, unknown>) {
  return detach({ records, outputs });
}

async function execute(run: ReturnType<typeof fixtureRun>, nodeId: string, snapshot: Snapshot) {
  const result = await run.dispatch(nodeId, snapshot.records, snapshot.outputs);
  expect(result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
  if (result.kind !== 'executed' || result.outcome !== 'succeeded') {
    throw new Error(`${nodeId} did not succeed`);
  }
  return committed([...snapshot.records, result.record], {
    ...snapshot.outputs,
    [nodeId]: result.output,
  });
}

describe('Fast interrupted dispatch replay', () => {
  it.each(fixtures)(
    'resumes after routing and specialist completion for $name with detached ledger and outputs',
    async ({ findings }) => {
      const uninterrupted = fixtureRun(findings);
      let baseline: Snapshot = { records: [], outputs: {} };
      for (const nodeId of ['start', 'route', 'targeted-review', 'finish']) {
        baseline = await execute(uninterrupted, nodeId, baseline);
      }

      for (const stopAfter of ['route', 'targeted-review'] as const) {
        const original = fixtureRun(findings);
        let saved: Snapshot = { records: [], outputs: {} };
        for (const nodeId of ['start', 'route', 'targeted-review', 'finish']) {
          saved = await execute(original, nodeId, saved);
          if (nodeId === stopAfter) break;
        }

        const restarted = fixtureRun(findings);
        const restored = detach(saved);
        for (const completed of restored.records.map((record) => record.nodeId)) {
          expect(await restarted.dispatch(completed, restored.records, restored.outputs)).toEqual({
            kind: 'already_completed',
            nodeId: completed,
          });
        }
        let resumed = restored;
        for (const nodeId of stopAfter === 'route' ? ['targeted-review', 'finish'] : ['finish']) {
          resumed = await execute(restarted, nodeId, resumed);
        }

        expect(resumed).toEqual(baseline);
        expect(restarted.route).not.toHaveBeenCalled();
        expect(restarted.review).toHaveBeenCalledTimes(stopAfter === 'route' ? 1 : 0);
        expect(restarted.scan).not.toHaveBeenCalled();
        expect(restarted.finish).toHaveBeenCalledOnce();
        if (stopAfter === 'route') {
          expect(restarted.review).toHaveBeenCalledWith(
            expect.objectContaining({
              agent: 'fixture-specialist',
              manifestVersion: '1.0.0',
              head,
            }),
          );
        }
        expect(original.route).toHaveBeenCalledOnce();
        expect(original.review).toHaveBeenCalledTimes(stopAfter === 'route' ? 0 : 1);
        expect(original.scan).not.toHaveBeenCalled();
        expect(original.finish).not.toHaveBeenCalled();
      }

      expect(uninterrupted.finish).toHaveBeenCalledOnce();
      expect(uninterrupted.scan).not.toHaveBeenCalled();
    },
  );

  it('rejects a mismatched graph digest and a failed required record before finish runs', async () => {
    const mismatch = fixtureRun([]);
    const completed: Snapshot = {
      records: [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'route', status: 'succeeded' },
        { nodeId: 'targeted-review', status: 'succeeded' },
      ],
      outputs: {
        start: { type: 'pull_request', admitted: true },
        route: { target: 'fixture-specialist' },
        'targeted-review': {
          agent: 'fixture-specialist',
          manifestVersion: '1.0.0',
          head,
          findings: [],
        },
      },
    };
    await expect(
      mismatch.dispatch('finish', completed.records, completed.outputs, 'c'.repeat(64)),
    ).rejects.toThrow('Workflow pin does not match completion ledger');
    expect(mismatch.finish).not.toHaveBeenCalled();

    const failed = fixtureRun([]);
    const failedRecords: WorkflowCompletionLedger['records'] = [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'route', status: 'succeeded' },
      { nodeId: 'targeted-review', status: 'failed' },
    ];
    await expect(failed.dispatch('finish', failedRecords, completed.outputs)).rejects.toThrow();
    expect(failed.finish).not.toHaveBeenCalled();
    expect(failed.review).not.toHaveBeenCalled();
    expect(failed.scan).not.toHaveBeenCalled();
  });
});
