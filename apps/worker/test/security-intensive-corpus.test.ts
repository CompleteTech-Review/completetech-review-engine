import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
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
const corpus = JSON.parse(
  readFileSync(new URL('./fixtures/security-intensive-corpus.json', import.meta.url), 'utf8'),
) as {
  head: string;
  cases: {
    id: string;
    report: Record<
      string,
      { status: 'completed' | 'unavailable'; findings: { id: string; summary: string }[] }
    >;
    scannerOrder: ('semgrep' | 'codeql')[];
  }[];
};
const head = corpus.head;
const digest = 'b'.repeat(64);
const scannerIds = { semgrep: 'fixture-semgrep', codeql: 'fixture-codeql' } as const;
const agents = [
  { key: 'fixture-threat-sentinel', manifestVersion: '1.0.0' },
  { key: 'fixture-threat-sentinel-verifier', manifestVersion: '1.0.0' },
];

type Summary = { id: string; summary: string };
type ScannerOutput = { scanner: string; head: string; findings: Summary[] };
type ReviewCall = {
  agent: string;
  manifestVersion: string;
  head: string;
  dependencies: Readonly<Record<string, unknown>>;
};

function setup(report: (typeof corpus.cases)[number]['report']) {
  const records: WorkflowCompletionLedger['records'] = [];
  const outputs: Record<string, unknown> = {};
  const scan = vi.fn(({ scanner, head: actualHead }: { scanner: string; head: string }) => {
    const stage = scanner === scannerIds.semgrep ? 'semgrep' : 'codeql';
    const observation = report[stage]!;
    if (observation.status === 'unavailable') throw new Error('synthetic scanner unavailable');
    return { scanner, head: actualHead, findings: observation.findings };
  });
  const review = vi.fn((call: ReviewCall) => ({
    agent: call.agent,
    manifestVersion: call.manifestVersion,
    head: call.head,
    dependencies: call.dependencies,
  }));
  const finish = vi.fn(
    ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) => dependencies,
  );
  const handlers = {
    ...createScannerSpecialistHandlers({
      head,
      inventory: { scanners: Object.values(scannerIds).map((key) => ({ key })), agents },
      scan,
      review,
    }),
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
    router: ({ preset }: { preset: string }) => {
      expect(preset).toBe('fixture-security-intensive');
      return { head };
    },
    handlers,
  });
  return { records, outputs, scan, review, finish, input };
}

async function execute(ctx: ReturnType<typeof setup>, nodeId: string) {
  const result = await dispatchWorkflowNode(ctx.input(nodeId));
  if (result.kind === 'executed' && result.outcome === 'succeeded') {
    ctx.records.push(result.record);
    ctx.outputs[nodeId] = result.output;
  } else if (result.kind === 'executed') {
    ctx.records.push(result.record);
  }
  return result;
}

async function completePrefix(ctx: ReturnType<typeof setup>) {
  for (const nodeId of ['start', 'route']) {
    expect(await execute(ctx, nodeId)).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
  }
}

describe('offline Security intensive acceptance corpus', () => {
  it.each(corpus.cases.filter((item) => item.id !== 'unavailable-codeql'))(
    '$id sends both completed summaries to deep once and verifies its output at the pinned head',
    async (fixture) => {
      const ctx = setup(fixture.report);
      await completePrefix(ctx);
      const scannerOutputs: Record<string, ScannerOutput> = {};

      for (const stage of fixture.scannerOrder) {
        const result = await execute(ctx, stage);
        expect(result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
        const output = ctx.outputs[stage] as ScannerOutput;
        scannerOutputs[stage] = output;
      }

      expect(await execute(ctx, 'threat-sentinel-deep')).toMatchObject({
        kind: 'executed',
        outcome: 'succeeded',
      });
      expect(ctx.review).toHaveBeenCalledTimes(1);
      expect(ctx.review.mock.calls[0]?.[0]).toMatchObject({
        agent: 'fixture-threat-sentinel',
        manifestVersion: '1.0.0',
        head,
        dependencies: { semgrep: scannerOutputs.semgrep, codeql: scannerOutputs.codeql },
      });

      expect(await execute(ctx, 'threat-sentinel-deep')).toEqual({
        kind: 'already_completed',
        nodeId: 'threat-sentinel-deep',
      });
      expect(ctx.review).toHaveBeenCalledTimes(1);
      expect(await execute(ctx, 'threat-sentinel-verifier')).toMatchObject({
        kind: 'executed',
        outcome: 'succeeded',
      });
      expect(ctx.review).toHaveBeenCalledTimes(2);
      expect(ctx.review.mock.calls[1]?.[0]).toMatchObject({
        agent: 'fixture-threat-sentinel-verifier',
        manifestVersion: '1.0.0',
        head,
        dependencies: {
          'threat-sentinel-deep': {
            agent: 'fixture-threat-sentinel',
            manifestVersion: '1.0.0',
            head,
            dependencies: { semgrep: scannerOutputs.semgrep, codeql: scannerOutputs.codeql },
          },
        },
      });
      expect(await execute(ctx, 'finish')).toMatchObject({
        kind: 'executed',
        outcome: 'succeeded',
      });
      expect(ctx.finish).toHaveBeenCalledOnce();
    },
  );

  it('resumes at deep after both scanner completions are recorded', async () => {
    const fixture = corpus.cases.find((item) => item.id === 'semgrep-then-codeql');
    if (!fixture) throw new Error('missing resume fixture');
    const ctx = setup(fixture.report);
    await completePrefix(ctx);
    expect(await execute(ctx, 'semgrep')).toMatchObject({ outcome: 'succeeded' });
    await expect(dispatchWorkflowNode(ctx.input('threat-sentinel-deep'))).rejects.toThrow();
    expect(await execute(ctx, 'codeql')).toMatchObject({ outcome: 'succeeded' });
    expect(await execute(ctx, 'threat-sentinel-deep')).toMatchObject({ outcome: 'succeeded' });
    expect(ctx.review).toHaveBeenCalledOnce();
  });

  it('keeps unavailable scanner evidence distinct from empty completed evidence and blocks required work', async () => {
    const fixture = corpus.cases.find((item) => item.id === 'unavailable-codeql');
    if (!fixture) throw new Error('missing unavailable fixture');
    const ctx = setup(fixture.report);
    await completePrefix(ctx);
    expect(await execute(ctx, 'semgrep')).toMatchObject({ outcome: 'succeeded' });
    const unavailable = await execute(ctx, 'codeql');
    expect(unavailable).toMatchObject({ outcome: 'handler_failed', record: { status: 'failed' } });
    expect(ctx.outputs).not.toHaveProperty('codeql');
    await expect(dispatchWorkflowNode(ctx.input('threat-sentinel-deep'))).rejects.toThrow();
    await expect(dispatchWorkflowNode(ctx.input('threat-sentinel-verifier'))).rejects.toThrow();
    await expect(dispatchWorkflowNode(ctx.input('finish'))).rejects.toThrow();
    expect(ctx.review).not.toHaveBeenCalled();
    expect(ctx.finish).not.toHaveBeenCalled();

    const empty = corpus.cases.find((item) => item.id === 'empty-completed-evidence');
    expect(empty?.report.semgrep?.findings).toEqual([]);
    expect(empty?.report.codeql?.findings).toEqual([]);
    expect(fixture.report.codeql?.status).toBe('unavailable');
  });
});
