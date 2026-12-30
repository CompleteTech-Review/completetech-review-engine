import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type Finding, type WorkflowCompletionLedger } from '@ctr/core';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';
import { createScannerSpecialistHandlers } from '../src/scanner-specialist-dispatch.js';

const document = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(
      new URL('./fixtures/workflow-security-intensive-v1.json', import.meta.url),
      'utf8',
    ),
  ),
);
const head = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const declaredOrder = [
  'start',
  'route',
  'semgrep',
  'codeql',
  'threat-sentinel-deep',
  'threat-sentinel-verifier',
  'finish',
] as const;

const defaultInventory = {
  scanners: [{ key: 'fixture-semgrep' }, { key: 'fixture-codeql' }],
  agents: [
    { key: 'fixture-threat-sentinel', manifestVersion: '1.0.0' },
    { key: 'fixture-threat-sentinel-verifier', manifestVersion: '1.0.0' },
  ],
};

const semgrepAdvisoryFinding: Finding = {
  id: 'semgrep-auth-header',
  fingerprint: 'fixture-semgrep-auth-header',
  agentId: 'fixture-semgrep',
  title: 'Unvalidated token header',
  body: 'Preconstructed synthetic Semgrep evidence for an unvalidated auth header.',
  severity: 'medium',
  evidenceLevel: 'static_tool',
  confidence: 0.7,
  file: 'src/auth.ts',
  line: 12,
  status: 'open',
  headSha: head,
};

const codeqlAdvisoryFinding: Finding = {
  id: 'codeql-input-sink',
  fingerprint: 'fixture-codeql-input-sink',
  agentId: 'fixture-codeql',
  title: 'Untrusted input reaches sink',
  body: 'Preconstructed synthetic CodeQL evidence for an unescaped input sink.',
  severity: 'medium',
  evidenceLevel: 'static_tool',
  confidence: 0.7,
  file: 'src/input.ts',
  line: 24,
  status: 'open',
  headSha: head,
};

const deepAdvisoryFinding: Finding = {
  id: 'threat-sentinel-advisory',
  fingerprint: 'fixture-threat-sentinel-advisory',
  agentId: 'fixture-threat-sentinel',
  title: 'Advisory input-handling risk',
  body: 'Synthetic model-inferred advisory note; no evidence is promoted.',
  severity: 'medium',
  evidenceLevel: 'model_inferred',
  confidence: 0.6,
  file: 'src/input.ts',
  line: 24,
  status: 'open',
  headSha: head,
};

interface ScannerOutput {
  scanner: string;
  head: string;
  findings: Finding[];
}

interface DeepOutput {
  agent: string;
  manifestVersion: string;
  head: string;
  scannerHeads: { semgrep: string; codeql: string };
  findings: Finding[];
}

interface VerifierOutput {
  agent: string;
  manifestVersion: string;
  head: string;
  status: 'clean' | 'advisory';
  verifiedFindingIds: string[];
  findings: Finding[];
}

const fixtures = [
  {
    name: 'clean',
    head,
    status: 'clean' as const,
    semgrepFindings: [] as Finding[],
    codeqlFindings: [] as Finding[],
    deepFindings: [] as Finding[],
  },
  {
    name: 'advisory',
    head,
    status: 'advisory' as const,
    semgrepFindings: [semgrepAdvisoryFinding],
    codeqlFindings: [codeqlAdvisoryFinding],
    deepFindings: [deepAdvisoryFinding],
  },
];

function createInputBuilder(
  records: WorkflowCompletionLedger['records'],
  outputs: Record<string, unknown>,
  handlers: ReturnType<typeof createScannerSpecialistHandlers> & {
    finish: (input: { dependencies: Readonly<Record<string, unknown>> }) => unknown;
  },
) {
  return (nodeId: string) => ({
    document,
    contentDigest: digest,
    ledger: { key: document.key, version: document.version, contentDigest: digest, records },
    nodeId,
    event: { type: 'pull_request' as const, admitted: true as const },
    outputs,
    copyOutput: (value: unknown): unknown => deserialize(serialize(value)),
    router: ({ preset }: { preset: string }) => {
      expect(preset).toBe('fixture-security-intensive');
      return { head };
    },
    handlers,
  });
}

describe('offline Security intensive preset', () => {
  it('validates the pinned workflow document and requires both scanners before deep', async () => {
    const semgrepNode = document.nodes.find((node) => node.id === 'semgrep');
    const codeqlNode = document.nodes.find((node) => node.id === 'codeql');
    const deepNode = document.nodes.find((node) => node.id === 'threat-sentinel-deep');
    const verifierNode = document.nodes.find((node) => node.id === 'threat-sentinel-verifier');
    expect(semgrepNode?.type).toBe('shared_scanner');
    expect(codeqlNode?.type).toBe('shared_scanner');
    expect(deepNode?.dependsOn).toEqual(['semgrep', 'codeql']);
    expect(verifierNode?.dependsOn).toEqual(['threat-sentinel-deep']);

    const records: WorkflowCompletionLedger['records'] = [];
    const outputs: Record<string, unknown> = {};
    const review = vi.fn();
    const handlers = {
      ...createScannerSpecialistHandlers({
        head,
        inventory: defaultInventory,
        scan: ({ scanner, head: actualHead }) => ({ scanner, head: actualHead, findings: [] }),
        review,
      }),
      finish: vi.fn(),
    };
    const input = createInputBuilder(records, outputs, handlers);

    for (const nodeId of ['start', 'route', 'semgrep']) {
      const result = await dispatchWorkflowNode(input(nodeId));
      expect(result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
      if (result.kind !== 'executed' || result.outcome !== 'succeeded')
        throw new Error('stage failed');
      records.push(result.record);
      outputs[nodeId] = result.output;
    }

    await expect(dispatchWorkflowNode(input('threat-sentinel-deep'))).rejects.toThrow(
      'Workflow node is not ready',
    );
    expect(review).not.toHaveBeenCalled();
  });

  it.each(fixtures)(
    'replays $name fixture in declared order with pinned head binding',
    async (fixture) => {
      const records: WorkflowCompletionLedger['records'] = [];
      const outputs: Record<string, unknown> = {};
      const order: string[] = [];

      const scan = vi.fn(
        ({ scanner, head: actualHead }: { scanner: string; head: string }): ScannerOutput => {
          expect(actualHead).toBe(fixture.head);
          if (scanner === 'fixture-semgrep')
            return { scanner, head: actualHead, findings: fixture.semgrepFindings };
          expect(scanner).toBe('fixture-codeql');
          return { scanner, head: actualHead, findings: fixture.codeqlFindings };
        },
      );

      const review = vi.fn(
        ({
          agent,
          manifestVersion,
          head: actualHead,
          dependencies,
        }: {
          agent: string;
          manifestVersion: string;
          head: string;
          dependencies: Readonly<Record<string, unknown>>;
        }): DeepOutput | VerifierOutput => {
          expect(actualHead).toBe(fixture.head);
          if (agent === 'fixture-threat-sentinel') {
            const semgrep = dependencies.semgrep as ScannerOutput;
            const codeql = dependencies.codeql as ScannerOutput;
            expect(semgrep.head).toBe(fixture.head);
            expect(codeql.head).toBe(fixture.head);
            return {
              agent,
              manifestVersion,
              head: actualHead,
              scannerHeads: { semgrep: semgrep.head, codeql: codeql.head },
              findings: fixture.deepFindings,
            };
          }
          expect(agent).toBe('fixture-threat-sentinel-verifier');
          const deep = dependencies['threat-sentinel-deep'] as DeepOutput;
          expect(deep.head).toBe(fixture.head);
          expect(deep.scannerHeads).toEqual({ semgrep: fixture.head, codeql: fixture.head });
          return {
            agent,
            manifestVersion,
            head: actualHead,
            status: deep.findings.length ? 'advisory' : 'clean',
            verifiedFindingIds: deep.findings.map((item) => item.id),
            findings: deep.findings,
          };
        },
      );

      const finish = vi.fn(
        ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) =>
          dependencies['threat-sentinel-verifier'],
      );

      const handlers = {
        ...createScannerSpecialistHandlers({
          head,
          inventory: defaultInventory,
          scan,
          review,
        }),
        finish,
      };
      const input = createInputBuilder(records, outputs, handlers);

      for (const nodeId of declaredOrder) {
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

        if (nodeId === 'threat-sentinel-deep') {
          expect(await dispatchWorkflowNode(input('threat-sentinel-deep'))).toEqual({
            kind: 'already_completed',
            nodeId: 'threat-sentinel-deep',
          });
          expect(review).toHaveBeenCalledTimes(1);
        }
      }

      expect(order).toEqual(declaredOrder);
      expect(scan.mock.calls.map(([call]) => [call.scanner, call.head])).toEqual([
        ['fixture-semgrep', fixture.head],
        ['fixture-codeql', fixture.head],
      ]);
      expect(
        review.mock.calls.map(([call]) => [call.agent, call.manifestVersion, call.head]),
      ).toEqual([
        ['fixture-threat-sentinel', '1.0.0', fixture.head],
        ['fixture-threat-sentinel-verifier', '1.0.0', fixture.head],
      ]);
      expect(finish).toHaveBeenCalledOnce();
      expect(outputs.finish).toEqual({
        agent: 'fixture-threat-sentinel-verifier',
        manifestVersion: '1.0.0',
        head: fixture.head,
        status: fixture.status,
        verifiedFindingIds: fixture.deepFindings.map((item) => item.id),
        findings: fixture.deepFindings,
      });
    },
  );

  it('prevents ThreatSentinel deep, verifier and finish when one scanner fails', async () => {
    const records: WorkflowCompletionLedger['records'] = [];
    const outputs: Record<string, unknown> = {};
    const review = vi.fn();
    const finish = vi.fn();
    const scan = vi.fn(({ scanner, head: actualHead }: { scanner: string; head: string }) => {
      if (scanner === 'fixture-semgrep') throw new Error('synthetic scanner failure');
      return { scanner, head: actualHead, findings: [] };
    });
    const handlers = {
      ...createScannerSpecialistHandlers({
        head,
        inventory: defaultInventory,
        scan,
        review,
      }),
      finish,
    };
    const input = createInputBuilder(records, outputs, handlers);

    for (const nodeId of ['start', 'route', 'semgrep', 'codeql']) {
      const result = await dispatchWorkflowNode(input(nodeId));
      if (result.kind !== 'executed') throw new Error('stage unavailable');
      records.push(result.record);
      if (result.outcome === 'succeeded') outputs[nodeId] = result.output;
      else
        expect(result).toEqual({
          kind: 'executed',
          record: { nodeId: 'semgrep', status: 'failed' },
          outcome: 'handler_failed',
        });
    }

    await expect(dispatchWorkflowNode(input('threat-sentinel-deep'))).rejects.toThrow();
    await expect(dispatchWorkflowNode(input('threat-sentinel-verifier'))).rejects.toThrow();
    await expect(dispatchWorkflowNode(input('finish'))).rejects.toThrow();
    expect(review).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
    expect(outputs).not.toHaveProperty('semgrep');
    expect(outputs).not.toHaveProperty('threat-sentinel-deep');
    expect(outputs).not.toHaveProperty('threat-sentinel-verifier');
  });

  it('fails the verifier and prevents finish when the verifier agent is missing', async () => {
    const records: WorkflowCompletionLedger['records'] = [];
    const outputs: Record<string, unknown> = {};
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
      }) => ({
        agent,
        manifestVersion,
        head: actualHead,
        findings: [],
      }),
    );
    const handlers = {
      ...createScannerSpecialistHandlers({
        head,
        inventory: {
          scanners: defaultInventory.scanners,
          agents: [{ key: 'fixture-threat-sentinel', manifestVersion: '1.0.0' }],
        },
        scan: ({ scanner, head: actualHead }) => ({ scanner, head: actualHead, findings: [] }),
        review,
      }),
      finish,
    };
    const input = createInputBuilder(records, outputs, handlers);

    for (const nodeId of [
      'start',
      'route',
      'semgrep',
      'codeql',
      'threat-sentinel-deep',
      'threat-sentinel-verifier',
    ]) {
      const result = await dispatchWorkflowNode(input(nodeId));
      if (result.kind !== 'executed') throw new Error('stage unavailable');
      records.push(result.record);
      if (result.outcome === 'succeeded') outputs[nodeId] = result.output;
      else
        expect(result).toEqual({
          kind: 'executed',
          record: { nodeId: 'threat-sentinel-verifier', status: 'failed' },
          outcome: 'handler_failed',
        });
    }

    await expect(dispatchWorkflowNode(input('finish'))).rejects.toThrow();
    expect(review.mock.calls.map(([call]) => call.agent)).toEqual(['fixture-threat-sentinel']);
    expect(finish).not.toHaveBeenCalled();
    expect(outputs).not.toHaveProperty('threat-sentinel-verifier');
  });

  it('fails ThreatSentinel deep when the inventory manifest version does not match', async () => {
    const records: WorkflowCompletionLedger['records'] = [];
    const outputs: Record<string, unknown> = {};
    const review = vi.fn();
    const finish = vi.fn();
    const handlers = {
      ...createScannerSpecialistHandlers({
        head,
        inventory: {
          scanners: defaultInventory.scanners,
          agents: [
            { key: 'fixture-threat-sentinel', manifestVersion: '2.0.0' },
            { key: 'fixture-threat-sentinel-verifier', manifestVersion: '1.0.0' },
          ],
        },
        scan: ({ scanner, head: actualHead }) => ({ scanner, head: actualHead, findings: [] }),
        review,
      }),
      finish,
    };
    const input = createInputBuilder(records, outputs, handlers);

    for (const nodeId of ['start', 'route', 'semgrep', 'codeql', 'threat-sentinel-deep']) {
      const result = await dispatchWorkflowNode(input(nodeId));
      if (result.kind !== 'executed') throw new Error('stage unavailable');
      records.push(result.record);
      if (result.outcome === 'succeeded') outputs[nodeId] = result.output;
      else
        expect(result).toEqual({
          kind: 'executed',
          record: { nodeId: 'threat-sentinel-deep', status: 'failed' },
          outcome: 'handler_failed',
        });
    }

    await expect(dispatchWorkflowNode(input('threat-sentinel-verifier'))).rejects.toThrow();
    await expect(dispatchWorkflowNode(input('finish'))).rejects.toThrow();
    expect(review).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
    expect(outputs).not.toHaveProperty('threat-sentinel-deep');
    expect(outputs).not.toHaveProperty('threat-sentinel-verifier');
  });
});
