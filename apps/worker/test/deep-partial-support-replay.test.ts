import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  WorkflowDocumentSchema,
  type AgentDecision,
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

const head = 'c'.repeat(40);
const digest = 'd'.repeat(64);
const copyOutput = (value: unknown): unknown => deserialize(serialize(value));

const mixedFindings: readonly Finding[] = [
  {
    id: 'runtime-blocker',
    fingerprint: 'fp-runtime-blocker',
    agentId: 'fixture-deep-reviewer',
    title: 'Runtime crash on empty payload',
    body: 'Observed runtime failure when processing an empty request body.',
    severity: 'blocker',
    evidenceLevel: 'runtime_verified',
    confidence: 0.95,
    file: 'src/handler.ts',
    line: 14,
    status: 'open',
    headSha: head,
  },
  {
    id: 'test-high-guard',
    fingerprint: 'fp-test-high-guard',
    agentId: 'fixture-deep-reviewer',
    title: 'Reproduced authorization guard bypass',
    body: 'Regression test reproduces missing guard on alternate branch.',
    severity: 'high',
    evidenceLevel: 'test_reproduced',
    confidence: 0.85,
    file: 'src/auth.ts',
    line: 42,
    status: 'open',
    headSha: head,
  },
  {
    id: 'static-medium-note',
    fingerprint: 'fp-static-medium-note',
    agentId: 'fixture-deep-reviewer',
    title: 'Unused fallback branch',
    body: 'Static check flagged an unreachable fallback branch.',
    severity: 'medium',
    evidenceLevel: 'static_tool',
    confidence: 0.9,
    file: 'src/fallback.ts',
    line: 7,
    status: 'open',
    headSha: head,
  },
  {
    id: 'model-high-advisory',
    fingerprint: 'fp-model-high-advisory',
    agentId: 'fixture-deep-reviewer',
    title: 'Possible stale cache read',
    body: 'Model inference noted a potential stale cache path.',
    severity: 'high',
    evidenceLevel: 'model_inferred',
    confidence: 0.99,
    file: 'src/cache.ts',
    line: 23,
    status: 'open',
    headSha: head,
  },
  {
    id: 'static-high-low-confidence',
    fingerprint: 'fp-static-high-low-confidence',
    agentId: 'fixture-deep-reviewer',
    title: 'Low-confidence static boundary warning',
    body: 'Static check reported a possible boundary issue below confidence threshold.',
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 0.6,
    file: 'src/bounds.ts',
    line: 19,
    status: 'open',
    headSha: head,
  },
];

const reorderedFindings: readonly Finding[] = [
  mixedFindings[4]!,
  mixedFindings[3]!,
  mixedFindings[2]!,
  mixedFindings[1]!,
  mixedFindings[0]!,
];

const expectedFindingEvaluations: AgentDecision['findingEvaluations'] = [
  {
    findingId: 'model-high-advisory',
    blocking: false,
    reason: 'evidence model_inferred is below static_tool',
  },
  {
    findingId: 'runtime-blocker',
    blocking: true,
    reason: 'finding meets the blocking policy',
  },
  {
    findingId: 'static-high-low-confidence',
    blocking: false,
    reason: 'confidence 0.6 is below 0.7',
  },
  {
    findingId: 'static-medium-note',
    blocking: false,
    reason: 'severity medium is below high',
  },
  {
    findingId: 'test-high-guard',
    blocking: true,
    reason: 'finding meets the blocking policy',
  },
];

const DIFF_MARKERS: ReadonlyArray<{ marker: string; findingId: string }> = [
  { marker: '- empty-payload-check', findingId: 'runtime-blocker' },
  { marker: '- unreachable-fallback', findingId: 'static-medium-note' },
];

function verifyIsolatedDiff(input: { head: string; diff: string }) {
  const lines = new Set(input.diff.split(/\r?\n/));
  return {
    head: input.head,
    supported: DIFF_MARKERS.filter(({ marker }) => lines.has(marker)).map(
      ({ findingId }) => findingId,
    ),
  };
}

const partialDiff = ['- empty-payload-check', '- unreachable-fallback'].join('\n');
const unsupportedDiff = '+ documentation update only';

interface ReplayCase {
  name: string;
  findings: readonly Finding[];
  diff: string;
  expectedSupported: string[];
}

const cases: readonly ReplayCase[] = [
  {
    name: 'partial support including a nonblocking observation',
    findings: mixedFindings,
    diff: partialDiff,
    expectedSupported: ['runtime-blocker', 'static-medium-note'],
  },
  {
    name: 'reordered findings with identical partial support',
    findings: reorderedFindings,
    diff: partialDiff,
    expectedSupported: ['runtime-blocker', 'static-medium-note'],
  },
  {
    name: 'no verifier support on the mixed findings set',
    findings: mixedFindings,
    diff: unsupportedDiff,
    expectedSupported: [],
  },
];

async function runReplayCase(replayCase: ReplayCase) {
  const records: WorkflowCompletionLedger['records'] = [];
  const outputs: Record<string, unknown> = {};
  const stageOrder: string[] = [];
  const verify = vi.fn(verifyIsolatedDiff);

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
      if (agent === 'fixture-deep-reviewer') {
        return {
          agent,
          manifestVersion,
          head: actualHead,
          findings: replayCase.findings,
        };
      }
      expect(agent).toBe('fixture-verifier');
      // Verifier fixture adapter receives only the pinned head and synthetic diff.
      return {
        agent,
        manifestVersion,
        ...verify({ head: actualHead, diff: replayCase.diff }),
      };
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
      const deep = dependencies.deep as {
        agent: string;
        manifestVersion: string;
        head: string;
        findings: Finding[];
      };
      const verifier = dependencies.verifier as {
        agent: string;
        manifestVersion: string;
        head: string;
        supported: string[];
      };
      expect(deep.agent).toBe('fixture-deep-reviewer');
      expect(deep.manifestVersion).toBe('1.0.0');
      expect(deep.head).toBe(head);
      expect(verifier.agent).toBe('fixture-verifier');
      expect(verifier.manifestVersion).toBe('1.0.0');
      expect(verifier.head).toBe(head);
      expect(verifier.supported).toEqual(replayCase.expectedSupported);

      return {
        head,
        deepAgent: { agent: deep.agent, manifestVersion: deep.manifestVersion },
        verifierAgent: { agent: verifier.agent, manifestVersion: verifier.manifestVersion },
        supported: verifier.supported,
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

  const makeInput = (nodeId: string) => ({
    document,
    contentDigest: digest,
    ledger: { key: document.key, version: document.version, contentDigest: digest, records },
    nodeId,
    event: { type: 'pull_request' as const, admitted: true as const },
    outputs,
    copyOutput,
    router: ({ preset }: { preset: string }) => {
      expect(preset).toBe('fixture-deep');
      return { head };
    },
    handlers: { ...specialists, consensus: reconcile, finish },
  });

  for (const nodeId of ['start', 'route', 'deep', 'verifier', 'reconcile', 'finish']) {
    const result = await dispatchWorkflowNode(makeInput(nodeId));
    expect(result).toMatchObject({
      kind: 'executed',
      record: { nodeId, status: 'succeeded' },
      outcome: 'succeeded',
    });
    if (result.kind !== 'executed' || result.outcome !== 'succeeded') {
      throw new Error(`stage ${nodeId} did not succeed`);
    }
    stageOrder.push(result.record.nodeId);
    records.push(result.record);
    outputs[nodeId] = result.output;
    if (nodeId === 'deep') {
      expect(await dispatchWorkflowNode(makeInput('deep'))).toEqual({
        kind: 'already_completed',
        nodeId: 'deep',
      });
      expect(review).toHaveBeenCalledTimes(1);
    }
  }

  return { stageOrder, outputs, records, review, verify, reconcile, finish };
}

describe('offline Deep partial-support replay', () => {
  it.each(cases)(
    'reconciles $name with hand-derived per-finding outcomes and preserved identities',
    async (replayCase) => {
      const { stageOrder, outputs, records, review, verify, reconcile, finish } =
        await runReplayCase(replayCase);

      expect(stageOrder).toEqual(['start', 'route', 'deep', 'verifier', 'reconcile', 'finish']);
      expect(records.map(({ nodeId, status }) => [nodeId, status])).toEqual([
        ['start', 'succeeded'],
        ['route', 'succeeded'],
        ['deep', 'succeeded'],
        ['verifier', 'succeeded'],
        ['reconcile', 'succeeded'],
        ['finish', 'succeeded'],
      ]);
      expect(verify).toHaveBeenCalledExactlyOnceWith({ head, diff: replayCase.diff });
      expect(review.mock.calls.map(([call]) => [call.agent, call.manifestVersion])).toEqual([
        ['fixture-deep-reviewer', '1.0.0'],
        ['fixture-verifier', '1.0.0'],
      ]);
      expect(reconcile).toHaveBeenCalledOnce();
      expect(finish).toHaveBeenCalledOnce();

      const expectedVoteSummary = {
        agree: replayCase.expectedSupported.length,
        disagree: 0,
        abstain: 0,
        total: replayCase.expectedSupported.length,
      };
      const expectedVoteSummaries = [...replayCase.expectedSupported].sort().map((findingId) => ({
        findingId,
        agree: 1,
        disagree: 0,
        abstain: 0,
        total: 1,
      }));
      const expectedDecision: AgentDecision = {
        outcome: 'blocking',
        blocking: true,
        reasons: ['finding meets the blocking policy', 'finding meets the blocking policy'],
        findingEvaluations: expectedFindingEvaluations,
        mandatoryTools: [],
        voteSummary: expectedVoteSummary,
        voteSummaries: expectedVoteSummaries,
      };

      expect(outputs.finish).toEqual({
        head,
        deepAgent: { agent: 'fixture-deep-reviewer', manifestVersion: '1.0.0' },
        verifierAgent: { agent: 'fixture-verifier', manifestVersion: '1.0.0' },
        supported: replayCase.expectedSupported,
        findings: replayCase.findings,
        decision: expectedDecision,
      });
    },
  );

  it('produces identical decisions when mixed findings are reordered', async () => {
    const original = await runReplayCase(cases[0]!);
    const reordered = await runReplayCase(cases[1]!);

    const originalFinish = original.outputs.finish as {
      findings: Finding[];
      decision: AgentDecision;
    };
    const reorderedFinish = reordered.outputs.finish as {
      findings: Finding[];
      decision: AgentDecision;
    };

    expect(originalFinish.findings.map((item) => item.id)).toEqual(
      mixedFindings.map((item) => item.id),
    );
    expect(reorderedFinish.findings.map((item) => item.id)).toEqual(
      reorderedFindings.map((item) => item.id),
    );
    expect(reorderedFinish.decision).toEqual(originalFinish.decision);
  });

  it('prevents reconciliation and finish when the verifier fails on the mixed case', async () => {
    const records: WorkflowCompletionLedger['records'] = [];
    const outputs: Record<string, unknown> = {};
    const stageOrder: string[] = [];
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
        if (agent === 'fixture-verifier') throw new Error('synthetic verifier failure');
        return {
          agent,
          manifestVersion,
          head: actualHead,
          findings: mixedFindings,
        };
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

    const makeInput = (nodeId: string) => ({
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
      const result = await dispatchWorkflowNode(makeInput(nodeId));
      if (result.kind !== 'executed') throw new Error(`stage ${nodeId} unavailable`);
      stageOrder.push(result.record.nodeId);
      records.push(result.record);
      if (result.outcome === 'succeeded') {
        outputs[nodeId] = result.output;
      } else {
        expect(result).toEqual({
          kind: 'executed',
          record: { nodeId: 'verifier', status: 'failed' },
          outcome: 'handler_failed',
        });
      }
    }

    expect(stageOrder).toEqual(['start', 'route', 'deep', 'verifier']);
    expect(records.map(({ nodeId, status }) => [nodeId, status])).toEqual([
      ['start', 'succeeded'],
      ['route', 'succeeded'],
      ['deep', 'succeeded'],
      ['verifier', 'failed'],
    ]);
    await expect(dispatchWorkflowNode(makeInput('reconcile'))).rejects.toThrow();
    await expect(dispatchWorkflowNode(makeInput('finish'))).rejects.toThrow();
    expect(reconcile).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
    expect(outputs).not.toHaveProperty('verifier');
    expect(outputs.deep).toEqual({
      agent: 'fixture-deep-reviewer',
      manifestVersion: '1.0.0',
      head,
      findings: mixedFindings,
    });
  });
});
