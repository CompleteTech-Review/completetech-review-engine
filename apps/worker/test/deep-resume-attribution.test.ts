import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  WorkflowDocumentSchema,
  type Finding,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';
import { createScannerSpecialistHandlers } from '../src/scanner-specialist-dispatch.js';

const document = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../docs/examples/workflow-deep-v1.json', import.meta.url), 'utf8'),
  ),
);
const digest = 'b'.repeat(64);
const version = '1.0.0';
const agentPins = {
  deep: { agent: 'fixture-deep-reviewer', manifestVersion: version },
  verifier: { agent: 'fixture-verifier', manifestVersion: version },
} as const;

type Run = {
  head: string;
  records: WorkflowCompletionLedger['records'];
  outputs: Record<string, unknown>;
  specialistCalls: number;
  verifyCalls: number;
};

function resultRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Restored specialist output must be an object');
  return value as Record<string, unknown>;
}

function assertPinnedOutput(nodeId: 'deep' | 'verifier', value: unknown, head: string) {
  const actual = resultRecord(value);
  const expected = agentPins[nodeId];
  if (
    actual.head !== head ||
    actual.agent !== expected.agent ||
    actual.manifestVersion !== expected.manifestVersion
  )
    throw new Error(`Restored ${nodeId} output does not match fixture pins`);
  return actual;
}

async function createRun(head: string, marker: string): Promise<Run> {
  const finding: Finding = {
    id: `finding-${marker}`,
    fingerprint: `fingerprint-${marker}`,
    agentId: agentPins.deep.agent,
    title: `Finding ${marker}`,
    body: `Synthetic evidence for ${marker}.`,
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 0.9,
    file: `src/${marker}.ts`,
    line: 1,
    status: 'open',
    headSha: head,
  };
  const records: WorkflowCompletionLedger['records'] = [];
  const outputs: Record<string, unknown> = {};
  const verify = vi.fn(() => ({ head, supported: [finding.id] }));
  const review = vi.fn(({ agent, manifestVersion }: { agent: string; manifestVersion: string }) =>
    agent === agentPins.deep.agent
      ? { agent, manifestVersion, head, findings: [finding] }
      : { agent, manifestVersion, ...verify() },
  );
  const handlers = createScannerSpecialistHandlers({
    head,
    inventory: {
      scanners: [],
      agents: [
        { key: agentPins.deep.agent, manifestVersion: agentPins.deep.manifestVersion },
        { key: agentPins.verifier.agent, manifestVersion: agentPins.verifier.manifestVersion },
      ],
    },
    scan: vi.fn(),
    review,
  });
  const input = (nodeId: string) => ({
    document,
    contentDigest: digest,
    ledger: { key: document.key, version: document.version, contentDigest: digest, records },
    nodeId,
    event: { type: 'pull_request' as const, admitted: true as const },
    outputs,
    copyOutput: (value: unknown): unknown => deserialize(serialize(value)),
    router: () => ({ head }),
    handlers,
  });
  for (const nodeId of ['start', 'route', 'deep', 'verifier']) {
    const dispatched = await dispatchWorkflowNode(input(nodeId));
    if (dispatched.kind !== 'executed' || dispatched.outcome !== 'succeeded')
      throw new Error(`${nodeId} did not succeed`);
    records.push(dispatched.record);
    outputs[nodeId] = dispatched.output;
  }
  return {
    head,
    records,
    outputs,
    specialistCalls: review.mock.calls.length,
    verifyCalls: verify.mock.calls.length,
  };
}

describe('Deep resume output attribution', () => {
  it('rejects restored outputs from another execution or pin set, then recovers with matching outputs', async () => {
    const first = await createRun('a'.repeat(40), 'alpha');
    const second = await createRun('c'.repeat(40), 'bravo');
    const records = structuredClone(first.records);
    const savedDeep = structuredClone(first.outputs.deep);
    const savedVerifier = structuredClone(first.outputs.verifier);
    const savedLedger = structuredClone(first.records);
    const calls = first.specialistCalls;

    const reconcile = vi.fn(
      ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) => {
        const deep = assertPinnedOutput('deep', dependencies.deep, first.head) as unknown as {
          findings: Finding[];
        };
        const verifier = assertPinnedOutput(
          'verifier',
          dependencies.verifier,
          first.head,
        ) as unknown as {
          supported: string[];
        };
        if (verifier.supported.join('\0') !== deep.findings.map(({ id }) => id).join('\0'))
          throw new Error('Verifier evidence does not match deep findings');
        return {
          head: first.head,
          findings: deep.findings,
          decision: computeAgentDecision({
            findings: deep.findings,
            votes: verifier.supported.map((findingId) => ({
              agentId: agentPins.verifier.agent,
              findingId,
              vote: 'agree',
            })),
          }),
        };
      },
    );
    const finish = vi.fn(
      ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) =>
        dependencies.reconcile,
    );
    const restored: Record<string, unknown> = { deep: savedDeep, verifier: savedVerifier };
    const input = (nodeId: string) => ({
      document,
      contentDigest: digest,
      ledger: { key: document.key, version: document.version, contentDigest: digest, records },
      nodeId,
      event: { type: 'pull_request' as const, admitted: true as const },
      outputs: restored,
      copyOutput: (value: unknown): unknown => deserialize(serialize(value)),
      handlers: { consensus: reconcile, finish },
    });
    const mismatch = async () => {
      const rejected = await dispatchWorkflowNode(input('reconcile'));
      expect(rejected).toMatchObject({
        kind: 'executed',
        record: { nodeId: 'reconcile', status: 'failed' },
        outcome: 'handler_failed',
      });
      await expect(dispatchWorkflowNode(input('finish'))).rejects.toThrow(
        'Workflow node is not ready',
      );
      expect(records).toEqual(savedLedger);
      expect(restored.reconcile).toBeUndefined();
      expect(finish).not.toHaveBeenCalled();
    };

    restored.verifier = second.outputs.verifier;
    await mismatch();
    restored.verifier = {
      ...(savedVerifier as Record<string, unknown>),
      manifestVersion: '2.0.0',
    };
    await mismatch();
    [restored.deep, restored.verifier] = [savedVerifier, savedDeep];
    await mismatch();
    expect(reconcile).toHaveBeenCalledTimes(3);
    expect(reconcile.mock.results.every(({ type }) => type === 'throw')).toBe(true);

    restored.deep = savedDeep;
    restored.verifier = savedVerifier;
    const recovered = await dispatchWorkflowNode(input('reconcile'));
    if (recovered.kind !== 'executed' || recovered.outcome !== 'succeeded')
      throw new Error('reconciliation did not recover');
    records.push(recovered.record);
    restored.reconcile = recovered.output;
    const finished = await dispatchWorkflowNode(input('finish'));
    if (finished.kind !== 'executed' || finished.outcome !== 'succeeded')
      throw new Error('finish did not recover');
    records.push(finished.record);

    expect(records.map(({ nodeId, status }) => [nodeId, status])).toEqual([
      ['start', 'succeeded'],
      ['route', 'succeeded'],
      ['deep', 'succeeded'],
      ['verifier', 'succeeded'],
      ['reconcile', 'succeeded'],
      ['finish', 'succeeded'],
    ]);
    expect(records.slice(0, savedLedger.length)).toEqual(savedLedger);
    expect(reconcile).toHaveBeenCalledTimes(4);
    expect(reconcile.mock.results.filter(({ type }) => type === 'throw')).toHaveLength(3);
    expect(reconcile.mock.results.filter(({ type }) => type === 'return')).toHaveLength(1);
    expect(finish).toHaveBeenCalledOnce();
    expect(first.specialistCalls).toBe(calls);
    expect(first.verifyCalls).toBe(1);
    expect(second.specialistCalls).toBe(2);
    expect(second.verifyCalls).toBe(1);
    expect(restored.deep).toEqual(savedDeep);
    expect(restored.verifier).toEqual(savedVerifier);
    expect(finished.output).toMatchObject({
      head: first.head,
      findings: [{ id: 'finding-alpha', headSha: first.head }],
      decision: { outcome: 'blocking' },
    });
  });
});
