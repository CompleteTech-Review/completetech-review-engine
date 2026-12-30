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
const head = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const finding: Finding = {
  id: 'missing-check',
  fingerprint: 'fixture-fingerprint',
  agentId: 'fixture-deep-reviewer',
  title: 'Missing check',
  body: 'The synthetic change removes a required check.',
  severity: 'high',
  evidenceLevel: 'static_tool',
  confidence: 0.9,
  file: 'src/example.ts',
  line: 1,
  status: 'open',
  headSha: head,
};
const fixtures = [
  { name: 'clean', head, diff: '+ safe change', findings: [] as Finding[] },
  { name: 'supported', head, diff: '- required check', findings: [finding] },
];

function verifyDiff(input: { head: string; diff: string }) {
  return {
    head: input.head,
    supported: input.diff.split(/\r?\n/).includes('- required check') ? ['missing-check'] : [],
  };
}

describe('offline Deep preset', () => {
  it.each(fixtures)(
    'runs $name through pinned review, isolated verification and reconciliation',
    async (fixture) => {
      const records: WorkflowCompletionLedger['records'] = [];
      const outputs: Record<string, unknown> = {};
      const order: string[] = [];
      const verify = vi.fn(verifyDiff);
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
          expect(actualHead).toBe(fixture.head);
          if (agent === 'fixture-deep-reviewer')
            return { agent, manifestVersion, head: actualHead, findings: fixture.findings };
          expect(agent).toBe('fixture-verifier');
          return { agent, manifestVersion, ...verify({ head: fixture.head, diff: fixture.diff }) };
        },
      );
      const specialists = createScannerSpecialistHandlers({
        head,
        inventory: {
          scanners: [],
          agents: [
            { key: 'fixture-deep-reviewer', manifestVersion: '1.0.0' },
            { key: 'fixture-verifier', manifestVersion: '1.0.0' },
          ],
        },
        scan: vi.fn(),
        review,
      });
      const reconcile = vi.fn(
        ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) => {
          const deep = dependencies.deep as { head: string; findings: Finding[] };
          const verifier = dependencies.verifier as { head: string; supported: string[] };
          expect(deep.head).toBe(head);
          expect(verifier.head).toBe(head);
          expect(verifier.supported).toEqual(deep.findings.map((item) => item.id));
          return {
            head,
            findings: deep.findings,
            decision: computeAgentDecision({
              findings: deep.findings,
              votes: verifier.supported.map((findingId) => ({
                agentId: 'fixture-verifier',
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
      const input = (nodeId: string) => ({
        document,
        contentDigest: digest,
        ledger: { key: document.key, version: document.version, contentDigest: digest, records },
        nodeId,
        event: { type: 'pull_request' as const, admitted: true as const },
        outputs,
        copyOutput: (value: unknown): unknown => deserialize(serialize(value)),
        router: ({ preset }: { preset: string }) => {
          expect(preset).toBe('fixture-deep');
          return { head };
        },
        handlers: { ...specialists, consensus: reconcile, finish },
      });
      for (const nodeId of ['start', 'route', 'deep', 'verifier', 'reconcile', 'finish']) {
        const result = await dispatchWorkflowNode(input(nodeId));
        expect(result).toMatchObject({
          kind: 'executed',
          record: { nodeId, status: 'succeeded' },
          outcome: 'succeeded',
        });
        if (result.kind !== 'executed' || result.outcome !== 'succeeded')
          throw new Error('stage failed');
        order.push(result.record.nodeId);
        records.push(result.record);
        outputs[nodeId] = result.output;
        if (nodeId === 'deep') {
          expect(await dispatchWorkflowNode(input('deep'))).toEqual({
            kind: 'already_completed',
            nodeId: 'deep',
          });
          expect(review).toHaveBeenCalledTimes(1);
        }
      }
      expect(order).toEqual(['start', 'route', 'deep', 'verifier', 'reconcile', 'finish']);
      expect(verify).toHaveBeenCalledExactlyOnceWith({ head, diff: fixture.diff });
      // Hold Deep's findings fixed while changing only the verifier's input.
      expect(verify({ head, diff: '+ safe change' }).supported).toEqual([]);
      expect(verify({ head, diff: '- required check' }).supported).toEqual(['missing-check']);
      expect(review.mock.calls.map(([input]) => [input.agent, input.manifestVersion])).toEqual([
        ['fixture-deep-reviewer', '1.0.0'],
        ['fixture-verifier', '1.0.0'],
      ]);
      expect(reconcile).toHaveBeenCalledOnce();
      expect(finish).toHaveBeenCalledOnce();
      expect(outputs.finish).toMatchObject({
        head,
        findings: fixture.findings,
        decision: {
          outcome: fixture.findings.length ? 'blocking' : 'non_blocking',
          voteSummary: { agree: fixture.findings.length },
          findingEvaluations: fixture.findings.map((item) =>
            expect.objectContaining({ findingId: item.id, blocking: true }),
          ),
        },
      });
    },
  );

  it('does not reconcile or finish when the verifier fails', async () => {
    const records: WorkflowCompletionLedger['records'] = [];
    const outputs: Record<string, unknown> = {};
    const reconcile = vi.fn();
    const finish = vi.fn();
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
        if (agent === 'fixture-verifier') throw new Error('synthetic failure');
        return { agent, manifestVersion, head: actualHead, findings: [finding] };
      },
    );
    const handlers = {
      ...createScannerSpecialistHandlers({
        head,
        inventory: {
          scanners: [],
          agents: [
            { key: 'fixture-deep-reviewer', manifestVersion: '1.0.0' },
            { key: 'fixture-verifier', manifestVersion: '1.0.0' },
          ],
        },
        scan: vi.fn(),
        review,
      }),
      consensus: reconcile,
      finish,
    };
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
      const result = await dispatchWorkflowNode(input(nodeId));
      if (result.kind !== 'executed') throw new Error('stage unavailable');
      records.push(result.record);
      if (result.outcome === 'succeeded') outputs[nodeId] = result.output;
      else
        expect(result).toEqual({
          kind: 'executed',
          record: { nodeId: 'verifier', status: 'failed' },
          outcome: 'handler_failed',
        });
    }
    await expect(dispatchWorkflowNode(input('reconcile'))).rejects.toThrow();
    await expect(dispatchWorkflowNode(input('finish'))).rejects.toThrow();
    expect(reconcile).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
    expect(outputs).not.toHaveProperty('verifier');
  });

  it('recovers reconciliation from the exact saved specialist outputs after resume gaps', async () => {
    const records: WorkflowCompletionLedger['records'] = [];
    const outputs: Record<string, unknown> = {};
    const verify = vi.fn(verifyDiff);
    const review = vi.fn(
      ({ agent, manifestVersion }: { agent: string; manifestVersion: string }) =>
        agent === 'fixture-deep-reviewer'
          ? { agent, manifestVersion, head, findings: [finding] }
          : {
              agent,
              manifestVersion,
              ...verify({ head, diff: '- required check' }),
            },
    );
    const reconcile = vi.fn(
      ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) => {
        const deep = dependencies.deep as { head: string; findings: Finding[] };
        const verifier = dependencies.verifier as { head: string; supported: string[] };
        expect(deep.head).toBe(head);
        expect(verifier.head).toBe(head);
        expect(verifier.supported).toEqual(deep.findings.map((item) => item.id));
        return {
          head,
          findings: deep.findings,
          decision: computeAgentDecision({
            findings: deep.findings,
            votes: verifier.supported.map((findingId) => ({
              agentId: 'fixture-verifier',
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
    const handlers = {
      ...createScannerSpecialistHandlers({
        head,
        inventory: {
          scanners: [],
          agents: [
            { key: 'fixture-deep-reviewer', manifestVersion: '1.0.0' },
            { key: 'fixture-verifier', manifestVersion: '1.0.0' },
          ],
        },
        scan: vi.fn(),
        review,
      }),
      consensus: reconcile,
      finish,
    };
    const copier = vi.fn((value: unknown): unknown => deserialize(serialize(value)));
    const input = (nodeId: string, copyOutput = copier) => ({
      document,
      contentDigest: digest,
      ledger: { key: document.key, version: document.version, contentDigest: digest, records },
      nodeId,
      event: { type: 'pull_request' as const, admitted: true as const },
      outputs,
      copyOutput,
      router: () => ({ head }),
      handlers,
    });
    for (const nodeId of ['start', 'route', 'deep', 'verifier']) {
      const result = await dispatchWorkflowNode(input(nodeId));
      if (result.kind !== 'executed' || result.outcome !== 'succeeded')
        throw new Error(`${nodeId} did not succeed`);
      records.push(result.record);
      outputs[nodeId] = result.output;
    }

    const savedRecords = structuredClone(records);
    const savedDeep = structuredClone(outputs.deep);
    const savedVerifier = structuredClone(outputs.verifier);
    const specialistCalls = review.mock.calls.length;
    for (const missingId of ['deep', 'verifier']) {
      const savedOutput = outputs[missingId];
      delete outputs[missingId];
      await expect(dispatchWorkflowNode(input('reconcile'))).rejects.toThrow(
        'Missing dependency output',
      );
      await expect(dispatchWorkflowNode(input('finish'))).rejects.toThrow();
      expect(records).toEqual(savedRecords);
      expect(reconcile).not.toHaveBeenCalled();
      expect(finish).not.toHaveBeenCalled();
      outputs[missingId] = savedOutput;
      expect(outputs[missingId]).toEqual(missingId === 'deep' ? savedDeep : savedVerifier);
    }

    const reconciled = await dispatchWorkflowNode(input('reconcile'));
    if (reconciled.kind !== 'executed' || reconciled.outcome !== 'succeeded')
      throw new Error('reconciliation did not recover');
    records.push(reconciled.record);
    outputs.reconcile = reconciled.output;

    const savedDecision = structuredClone(outputs.reconcile);
    const failedCopy = vi.fn((value: unknown): unknown => {
      if (value === outputs.reconcile) throw new Error('synthetic copy failure');
      return deserialize(serialize(value));
    });
    await expect(dispatchWorkflowNode(input('finish', failedCopy))).rejects.toThrow(
      'synthetic copy failure',
    );
    expect(records).toEqual([...savedRecords, reconciled.record]);
    expect(outputs.deep).toEqual(savedDeep);
    expect(outputs.verifier).toEqual(savedVerifier);
    expect(outputs.reconcile).toEqual(savedDecision);
    expect(reconcile).toHaveBeenCalledOnce();
    expect(finish).not.toHaveBeenCalled();

    const finished = await dispatchWorkflowNode(input('finish'));
    if (finished.kind !== 'executed' || finished.outcome !== 'succeeded')
      throw new Error('finish did not recover');
    records.push(finished.record);
    outputs.finish = finished.output;

    expect(review).toHaveBeenCalledTimes(specialistCalls);
    expect(verify).toHaveBeenCalledOnce();
    expect(outputs.deep).toEqual(savedDeep);
    expect(outputs.verifier).toEqual(savedVerifier);
    expect(outputs.finish).toMatchObject({
      head,
      findings: [finding],
      decision: {
        outcome: 'blocking',
        voteSummary: { agree: 1 },
        findingEvaluations: [expect.objectContaining({ findingId: finding.id, blocking: true })],
      },
    });
    expect(records.map(({ nodeId, status }) => [nodeId, status])).toEqual([
      ['start', 'succeeded'],
      ['route', 'succeeded'],
      ['deep', 'succeeded'],
      ['verifier', 'succeeded'],
      ['reconcile', 'succeeded'],
      ['finish', 'succeeded'],
    ]);
  });
});
