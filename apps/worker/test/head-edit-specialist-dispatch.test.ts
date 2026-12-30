import { createHash } from 'node:crypto';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  classifyChangedAreas,
  evaluateRoutingFloor,
  WorkflowDocumentSchema,
  type PolicyLayer,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import type { BaseConfigClient, BaseConfigSource, InstallationBinding } from '@ctr/github-app';
import { BASE_POLICY_PATH, resolveBasePolicy } from '../src/resolve-base-policy.js';
import { createScannerSpecialistHandlers } from '../src/scanner-specialist-dispatch.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const baseSha = 'b'.repeat(40);
const headSha = 'a'.repeat(40);
const binding: InstallationBinding = {
  app: 'review',
  installationId: 101,
  repositoryId: 202,
  owner: 'acme',
  repo: 'widget',
};
const baseBranch = 'main';
const requiredAgent = 'base-required-specialist';
const manifestVersion = '1.0.0';
const digest = 'c'.repeat(64);
const inheritedLayers: PolicyLayer[] = [];
const copyOutput = (value: unknown) => deserialize(serialize(value));

function source(content: string, sha: string): BaseConfigSource {
  const bytes = Buffer.from(content, 'utf8');
  return {
    ...binding,
    baseBranch,
    baseSha: sha,
    path: BASE_POLICY_PATH,
    content,
    blobSha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
  };
}

const baseConfig = source(`schemaVersion: 1\nagents:\n  - ${requiredAgent}\n`, baseSha);
const headConfig = source('schemaVersion: 1\nagents:\n  - head-only-agent\n', headSha);

function workflow(agent: string) {
  return WorkflowDocumentSchema.parse({
    schemaVersion: 1,
    key: 'head-edit-regression',
    version: 1,
    nodes: [
      { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
      {
        id: 'scan',
        type: 'shared_scanner',
        dependsOn: ['start'],
        config: { scanner: 'fixture-scanner', timeoutMs: 1000, maxCostMicrousd: 10 },
      },
      {
        id: 'specialist',
        type: 'specialist_agent',
        dependsOn: ['scan'],
        config: { agent, manifestVersion, timeoutMs: 1000, maxCostMicrousd: 10 },
      },
      { id: 'finish', type: 'finish', dependsOn: ['specialist'], config: {} },
    ],
  });
}

describe('head-edit specialist dispatch', () => {
  it('runs a base-required specialist selected by core routing on the pinned head', async () => {
    const read = vi.fn(
      async ({ baseSha: requestedSha }: { baseBranch: string; baseSha: string }) => {
        if (requestedSha === headSha) return headConfig;
        return baseConfig;
      },
    );
    const resolved = await resolveBasePolicy({
      binding,
      baseBranch,
      baseSha,
      inheritedLayers,
      client: { read } satisfies Pick<BaseConfigClient, 'read'>,
    });

    const diffPaths = ['src/ordinary-change.ts'];
    const routingInput = {
      classification: classifyChangedAreas(diffPaths),
      context: { labels: [] as string[], risk: 'low' as const },
      conditions: {},
    };
    const diffOnlyFloor = evaluateRoutingFloor({
      ...routingInput,
      policy: { mandatoryAgents: [] },
    });
    const floor = evaluateRoutingFloor({
      ...routingInput,
      policy: { mandatoryAgents: resolved.policy.values.mandatoryAgents },
    });
    const requiredSelection = floor.mandatoryAgents.filter((agent) =>
      resolved.policy.values.mandatoryAgents.includes(agent),
    );
    expect(requiredSelection).toContain(requiredAgent);

    const review = vi.fn(
      ({
        agent,
        manifestVersion: version,
        head,
      }: {
        agent: string;
        manifestVersion: string;
        head: string;
      }) => ({ agent, manifestVersion: version, head, findings: [] }),
    );
    const scan = vi.fn(({ scanner, head }: { scanner: string; head: string }) => ({
      scanner,
      head,
      artifact: 'synthetic scan output',
    }));
    const handlers = createScannerSpecialistHandlers({
      head: headSha,
      inventory: {
        scanners: [{ key: 'fixture-scanner' }],
        agents: requiredSelection.map((key) => ({ key, manifestVersion })),
      },
      scan,
      review,
    });
    const document = workflow(requiredSelection[0]!);
    const records: WorkflowCompletionLedger['records'] = [];
    const outputs: Record<string, unknown> = {};
    for (const nodeId of ['start', 'scan', 'specialist']) {
      const result = await dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger: { key: document.key, version: document.version, contentDigest: digest, records },
        nodeId,
        event: { type: 'pull_request', admitted: true },
        outputs,
        copyOutput,
        handlers,
      });
      expect(result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
      if (result.kind !== 'executed' || result.outcome !== 'succeeded')
        throw new Error(`Workflow node ${nodeId} did not succeed`);
      records.push(result.record);
      outputs[nodeId] = result.output;
    }

    expect(read).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledWith({ baseBranch, baseSha }, undefined);
    expect(read.mock.calls.map(([request]) => request.baseSha)).toEqual([baseSha]);
    expect(diffOnlyFloor.mandatoryAgents).not.toContain(requiredAgent);
    expect(scan).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ scanner: 'fixture-scanner', head: headSha }),
    );
    expect(review).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ agent: requiredAgent, manifestVersion, head: headSha }),
    );
    expect(outputs.specialist).toMatchObject({ agent: requiredAgent, head: headSha });
  });

  it('records an unavailable pinned specialist as a visible dispatch failure', async () => {
    const document = workflow(requiredAgent);
    const handlers = createScannerSpecialistHandlers({
      head: headSha,
      inventory: { scanners: [{ key: 'fixture-scanner' }], agents: [] },
      scan: vi.fn(({ scanner, head }: { scanner: string; head: string }) => ({ scanner, head })),
      review: vi.fn(),
    });
    const result = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: {
        key: document.key,
        version: document.version,
        contentDigest: digest,
        records: [
          { nodeId: 'start', status: 'succeeded' },
          { nodeId: 'scan', status: 'succeeded' },
        ],
      },
      nodeId: 'specialist',
      event: { type: 'pull_request', admitted: true },
      outputs: { start: { type: 'pull_request', admitted: true }, scan: {} },
      copyOutput,
      handlers,
    });
    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: 'specialist', status: 'failed' },
      outcome: 'handler_failed',
    });
  });
});
