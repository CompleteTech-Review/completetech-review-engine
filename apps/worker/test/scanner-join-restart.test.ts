import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import {
  createScannerSpecialistHandlers,
  type ScannerSpecialistOptions,
} from '../src/scanner-specialist-dispatch.js';
import { dispatchWorkflowNode, type WorkflowNodeHandlers } from '../src/workflow-node-dispatch.js';

const fixture = readFileSync(
  new URL('./fixtures/workflow-security-intensive-v1.json', import.meta.url),
  'utf8',
);
const head = 'a'.repeat(40);
const contentDigest = 'b'.repeat(64);
const deep = 'threat-sentinel-deep';
const verifier = 'threat-sentinel-verifier';
const downstream = [deep, verifier, 'finish'];
const orders = [
  { first: 'semgrep', sibling: 'codeql' },
  { first: 'codeql', sibling: 'semgrep' },
] as const;

// Only the advisory finding identities and evidence levels from security-intensive-preset.test.ts.
const evidence = {
  semgrep: {
    scanner: 'fixture-semgrep',
    head,
    findings: [{ id: 'semgrep-auth-header', headSha: head, evidenceLevel: 'static_tool' }],
  },
  codeql: {
    scanner: 'fixture-codeql',
    head,
    findings: [{ id: 'codeql-input-sink', headSha: head, evidenceLevel: 'static_tool' }],
  },
};
const advisory = { id: 'threat-sentinel-advisory', headSha: head, evidenceLevel: 'model_inferred' };

interface Snapshot {
  ledger: WorkflowCompletionLedger;
  outputs: Record<string, unknown>;
}

function createRun(saved?: Snapshot) {
  const document = WorkflowDocumentSchema.parse(JSON.parse(fixture));
  const state: Snapshot = saved ?? {
    ledger: { key: document.key, version: document.version, contentDigest, records: [] },
    outputs: {},
  };
  const scan = vi.fn<ScannerSpecialistOptions['scan']>(({ scanner }) =>
    scanner === evidence.semgrep.scanner ? evidence.semgrep : evidence.codeql,
  );
  const review = vi.fn<ScannerSpecialistOptions['review']>(
    ({ agent, manifestVersion, head, dependencies }) => {
      const identity = { agent, manifestVersion, head };
      if (agent === 'fixture-threat-sentinel') {
        const semgrep = dependencies.semgrep as typeof evidence.semgrep;
        const codeql = dependencies.codeql as typeof evidence.codeql;
        return {
          ...identity,
          scannerHeads: { semgrep: semgrep.head, codeql: codeql.head },
          findings: [advisory],
        };
      }
      const { findings } = dependencies[deep] as { findings: (typeof advisory)[] };
      return {
        ...identity,
        status: findings.length ? 'advisory' : 'clean',
        verifiedFindingIds: findings.map(({ id }) => id),
        findings,
      };
    },
  );
  const finish = vi.fn<NonNullable<WorkflowNodeHandlers['finish']>>(
    ({ dependencies }) => dependencies[verifier],
  );
  const handlers = {
    ...createScannerSpecialistHandlers({
      head,
      inventory: {
        scanners: [{ key: 'fixture-semgrep' }, { key: 'fixture-codeql' }],
        agents: [
          { key: 'fixture-threat-sentinel', manifestVersion: '1.0.0' },
          { key: 'fixture-threat-sentinel-verifier', manifestVersion: '1.0.0' },
        ],
      },
      scan,
      review,
    }),
    finish,
  };
  const dispatch = (nodeId: string) =>
    dispatchWorkflowNode({
      document,
      contentDigest,
      ...state,
      nodeId,
      event: { type: 'pull_request', admitted: true },
      copyOutput: (value) => deserialize(serialize(value)),
      router: () => ({ head }),
      handlers,
    });

  async function succeed(...nodes: string[]) {
    for (const nodeId of nodes) {
      const result = await dispatch(nodeId);
      if (result.kind !== 'executed' || result.outcome !== 'succeeded')
        throw new Error(`Expected ${nodeId} to succeed`);
      expect(result.record).toEqual({ nodeId, status: 'succeeded' });
      state.ledger.records.push(result.record);
      state.outputs[nodeId] = result.output;
    }
  }

  return {
    state,
    scan,
    review,
    finish,
    dispatch,
    succeed,
    replay: () => replayWorkflowGraph(document, contentDigest, state.ledger),
  };
}

type Run = ReturnType<typeof createRun>;

function expectOnlyScan(run: Run, id: keyof typeof evidence) {
  expect(run.scan).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      scanner: evidence[id].scanner,
      head,
      dependencies: { route: { head } },
    }),
  );
}

function expectNoDownstream(run: Run) {
  expect(run.review).not.toHaveBeenCalled();
  expect(run.finish).not.toHaveBeenCalled();
  for (const id of downstream) {
    expect(run.state.outputs).not.toHaveProperty(id);
    expect(run.state.ledger.records).not.toContainEqual(expect.objectContaining({ nodeId: id }));
  }
}

async function restartAfter(first: keyof typeof evidence, sibling: keyof typeof evidence) {
  const before = createRun();
  await before.succeed('start', 'route');
  expect(before.replay().ready).toEqual(['codeql', 'semgrep']);
  await before.succeed(first);
  expectOnlyScan(before, first);
  expect(before.state.outputs[first]).toEqual(evidence[first]);
  expectNoDownstream(before);

  const saved = serialize(before.state);
  const run = createRun(deserialize(saved) as Snapshot);
  expect(run.state).toEqual(before.state);
  expect(run.state.ledger.records).not.toBe(before.state.ledger.records);
  expect(run.state.outputs[first]).not.toBe(before.state.outputs[first]);
  expect(run.replay().ready).toEqual([sibling]);
  await expect(run.dispatch(first)).resolves.toEqual({ kind: 'already_completed', nodeId: first });
  await expect(run.dispatch(deep)).rejects.toThrow('Workflow node is not ready');
  expect(run.scan).not.toHaveBeenCalled();
  expectNoDownstream(run);
  expect(run.state).toEqual(before.state);
  return run;
}

describe.each(orders)('Security intensive restart after $first', ({ first, sibling }) => {
  it.each([false, true])(
    'matches uninterrupted execution (withhold saved output: %s)',
    async (withhold) => {
      const control = createRun();
      await control.succeed('start', 'route', first, sibling, ...downstream);
      expect(control.scan.mock.calls.map(([call]) => call.scanner)).toEqual([
        evidence[first].scanner,
        evidence[sibling].scanner,
      ]);

      const run = await restartAfter(first, sibling);
      const { outputs } = run.state;
      const savedOutput = outputs[first];
      if (withhold) {
        delete outputs[first];
        await expect(run.dispatch(first)).resolves.toEqual({
          kind: 'already_completed',
          nodeId: first,
        });
      }
      await run.succeed(sibling);
      expect(run.replay().ready).toEqual([deep]);

      if (withhold) {
        const incomplete = structuredClone(run.state);
        await expect(run.dispatch(deep)).rejects.toThrow('Missing dependency output');
        await expect(run.dispatch(verifier)).rejects.toThrow('Workflow node is not ready');
        await expect(run.dispatch('finish')).rejects.toThrow('Workflow node is not ready');
        expect(run.state).toStrictEqual(incomplete);
        expectNoDownstream(run);
        outputs[first] = savedOutput;
      }

      await run.succeed(...downstream);
      expectOnlyScan(run, sibling);
      expect(
        run.review.mock.calls.map(([{ agent, manifestVersion, head, dependencies }]) => ({
          agent,
          manifestVersion,
          head,
          dependencies,
        })),
      ).toEqual([
        {
          agent: 'fixture-threat-sentinel',
          manifestVersion: '1.0.0',
          head,
          dependencies: evidence,
        },
        {
          agent: 'fixture-threat-sentinel-verifier',
          manifestVersion: '1.0.0',
          head,
          dependencies: { [deep]: outputs[deep] },
        },
      ]);
      expect(run.finish).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ dependencies: { [verifier]: outputs[verifier] } }),
      );
      expect(outputs.finish).toEqual({
        agent: 'fixture-threat-sentinel-verifier',
        manifestVersion: '1.0.0',
        head,
        status: 'advisory',
        verifiedFindingIds: [advisory.id],
        findings: [advisory],
      });
      expect(run.state).toStrictEqual(control.state);
    },
  );

  it('retains a failed sibling and prevents every descendant', async () => {
    const run = await restartAfter(first, sibling);
    run.scan.mockImplementationOnce(() => {
      throw new Error('synthetic scanner failure');
    });
    const saved = structuredClone(run.state);
    const result = await run.dispatch(sibling);
    expect(result).toEqual({
      kind: 'executed',
      outcome: 'handler_failed',
      record: { nodeId: sibling, status: 'failed' },
    });
    if (result.kind !== 'executed') throw new Error('Expected a terminal scanner record');
    run.state.ledger.records.push(result.record);
    expect(run.replay().prevented).toEqual([...downstream].sort());
    for (const id of downstream) {
      await expect(run.dispatch(id)).rejects.toThrow('Workflow node is not ready');
    }
    expectOnlyScan(run, sibling);
    expectNoDownstream(run);
    expect(run.state.outputs).not.toHaveProperty(sibling);
    expect(run.state.outputs).toStrictEqual(saved.outputs);
    expect(run.state.ledger.records).toEqual([...saved.ledger.records, result.record]);
  });
});
