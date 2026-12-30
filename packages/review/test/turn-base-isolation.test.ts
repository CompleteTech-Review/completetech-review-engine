import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildSharedPrContext } from '../src/shared-pr-context.js';
import { buildWorkflowTurnContext } from '../src/workflow-turn-context.js';

const headSha = 'a'.repeat(40);
const binding = { tenantId: 'tenant', runId: 'run', headSha };
const model = { provider: 'provider', model: 'model', modelRevision: 'revision' };
const turn = { id: 'next', dependsOn: ['previous'], model };
const prior = {
  binding,
  turnId: 'previous',
  model,
  transcript: [{ role: 'assistant' as const, content: 'authorized predecessor' }],
};
const finding = {
  id: 'finding',
  fingerprint: 'fp',
  agentId: 'agent',
  title: 'title',
  body: 'finding body',
  severity: 'high' as const,
  evidenceLevel: 'model_inferred' as const,
  confidence: 0.5,
  file: 'src/a.ts',
  headSha,
};
const digest = (encodedContext: string) =>
  createHash('sha256').update(encodedContext).digest('hex');

function sharedContext() {
  const id = '00000000-0000-0000-0000-000000000001';
  const document = JSON.stringify({
    schemaVersion: 1,
    app: 'review',
    installationId: 2,
    repositoryId: 3,
    owner: 'owner',
    repo: 'repo',
    pullNumber: 1,
    headSha,
    baseSha: 'b'.repeat(40),
    mergeBaseSha: 'c'.repeat(40),
    files: [],
    diff: 'opaque diff text with transcript: should remain ordinary diff content',
  });
  const section = (items: Array<Record<string, unknown>> = []) => ({
    formatVersion: 1,
    status: 'complete',
    tenantId: id,
    runId: id,
    snapshotId: id,
    headSha,
    sourceId: 'source',
    sourceDigest: 'd'.repeat(64),
    items,
  });
  return buildSharedPrContext({
    binding: {
      tenantId: id,
      runId: id,
      snapshotId: id,
      repositoryId: id,
      pullNumber: 1,
      headSha,
      app: 'review',
      installationId: id,
      githubAppId: 1,
      githubInstallationId: 2,
      githubRepositoryId: 3,
      owner: 'owner',
      repo: 'repo',
    },
    capture: {
      document,
      contentHash: digest(document),
      tenantId: id,
      runId: id,
      snapshotId: id,
      repositoryId: id,
      pullNumber: 1,
      headSha,
      app: 'review',
      installationId: id,
      githubAppId: 1,
    },
    auxiliary: {
      symbols: section(),
      requirements: section([
        { id: 'requirement', text: 'opaque requirements text: prior findings' },
      ]),
      evidence: section(),
    },
    budgetBytes: 100_000,
  });
}

function artifact(payload: unknown) {
  const encodedContext = `ctr-shared-pr-context-v1\n${JSON.stringify(payload)}`;
  return {
    formatVersion: 1 as const,
    encodedContext,
    contextHash: digest(encodedContext),
    byteLength: Buffer.byteLength(encodedContext),
  };
}

describe('workflow turn base isolation', () => {
  it('accepts the actual shared builder envelope and keeps diff and requirement text opaque', () => {
    const built = sharedContext();
    const request = {
      binding: {
        tenantId: '00000000-0000-0000-0000-000000000001',
        runId: '00000000-0000-0000-0000-000000000001',
        headSha,
      },
      base: built,
      turn: { id: 'fresh', dependsOn: [], model },
      budgetBytes: 100_000,
      mode: 'fresh' as const,
    };
    const output = buildWorkflowTurnContext(request).encodedContext;
    expect(output).toContain('opaque diff text with transcript');
    expect(output).toContain('opaque requirements text: prior findings');
  });

  it('rejects correctly digested history fields in the base for every mode', () => {
    const basePayload = {
      formatVersion: 1,
      binding,
      transcript: prior.transcript,
      findings: [{ ...finding, status: 'open' }],
    };
    const request = {
      binding,
      base: artifact(basePayload),
      turn,
      budgetBytes: 100_000,
    };
    for (const mode of ['fresh', 'continued', 'findings-only'] as const) {
      const modeInput =
        mode === 'continued'
          ? { ...request, mode, prior }
          : mode === 'findings-only'
            ? { ...request, mode, findings: { binding, records: [finding] } }
            : { ...request, mode };
      expect(() => buildWorkflowTurnContext(modeInput)).toThrow('binding_mismatch');
    }
  });

  it('rejects history channels smuggled into the base binding', () => {
    const request = {
      binding,
      base: artifact({ formatVersion: 1, binding: { ...binding, transcript: prior.transcript } }),
      turn: { id: 'fresh', dependsOn: [], model },
      budgetBytes: 100_000,
      mode: 'fresh',
    };
    expect(() => buildWorkflowTurnContext(request)).toThrow('binding_mismatch');
  });

  it('keeps minimal fixtures and declared mode channels, with predecessor pinning', () => {
    const base = artifact({ formatVersion: 1, binding });
    const request = { binding, base, turn, budgetBytes: 100_000 };
    expect(buildWorkflowTurnContext({ ...request, mode: 'fresh' }).encodedContext).not.toContain(
      'authorized predecessor',
    );
    const continued = buildWorkflowTurnContext({ ...request, mode: 'continued', prior });
    expect(continued.encodedContext).toContain('authorized predecessor');
    expect(() =>
      buildWorkflowTurnContext({
        ...request,
        mode: 'continued',
        turn: { ...turn, dependsOn: [] },
        prior,
      }),
    ).toThrow('predecessor_mismatch');
    const findingsOnly = buildWorkflowTurnContext({
      ...request,
      mode: 'findings-only',
      findings: { binding, records: [finding] },
    });
    expect(findingsOnly.encodedContext).toContain('finding body');
    expect(findingsOnly.encodedContext).not.toContain('authorized predecessor');
  });
});
