import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildSharedPrContext } from '../src/shared-pr-context.js';
import { buildWorkflowTurnContext } from '../src/workflow-turn-context.js';

const headSha = 'a'.repeat(40);
const sharedId = '00000000-0000-0000-0000-000000000001';
const binding = { tenantId: sharedId, runId: sharedId, headSha };
const model = { provider: 'provider', model: 'model', modelRevision: 'revision' };
const turn = { id: 'findings-turn', dependsOn: [], model };
const prefix = 'ctr-workflow-turn-context-v1\n';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

function sharedBase() {
  const id = sharedId;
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
    diff: 'shared base diff from the captured pull request',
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
      requirements: section([{ id: 'req', text: 'shared requirement context' }]),
      evidence: section(),
    },
    budgetBytes: 100_000,
  });
}

function record(branch: string, index: number) {
  return {
    id: `finding-${index % 37}`,
    fingerprint: `${branch}-fingerprint-${index}`,
    agentId: branch,
    title: `${branch} finding ${index}`,
    body: `Structured finding ${index} supplied by ${branch}.`,
    severity: 'high' as const,
    evidenceLevel: 'model_inferred' as const,
    confidence: 0.75,
    file: `src/${branch}/${index}.ts`,
    headSha,
  };
}

function branches(counts: readonly number[]) {
  return counts.map((count, branchIndex) =>
    Array.from({ length: count }, (_, index) => record(`branch-${branchIndex}`, index)),
  );
}

function build(
  records: unknown[],
  base = sharedBase(),
  mode: 'findings-only' | 'fresh' = 'findings-only',
) {
  const common = { binding, base, turn, budgetBytes: 8_388_608 };
  return mode === 'fresh'
    ? buildWorkflowTurnContext({ ...common, mode })
    : buildWorkflowTurnContext({ ...common, mode, findings: { binding, records } });
}

function payload(encodedContext: string) {
  return JSON.parse(encodedContext.slice(prefix.length)) as {
    mode: string;
    findings?: unknown[];
  };
}

describe('findings handoff branch permutations', () => {
  it.each([999, 1000])('accepts %i records within the findings record limit', (count) => {
    const supplied = branches([333, 333, count - 666]).flat();
    const output = build(supplied);
    const decoded = payload(output.encodedContext);

    expect(output.byteLength).toBe(Buffer.byteLength(output.encodedContext));
    expect(decoded.findings).toEqual(supplied.map((item) => ({ ...item, status: 'open' })));
    expect((decoded.findings?.[0] as { id: string }).id).toBe(
      (decoded.findings?.[37] as { id: string }).id,
    );
  });

  it('rejects 1001 records even when the byte budget can hold them', () => {
    const supplied = branches([334, 334, 333]).flat();
    expect(supplied).toHaveLength(1001);
    expect(() => build(supplied)).toThrow();
  });

  it.each([
    ['wrong head', (last: ReturnType<typeof record>) => ({ ...last, headSha: 'b'.repeat(40) })],
    [
      'undeclared transcript field',
      (last: ReturnType<typeof record>) => ({ ...last, transcript: 'private branch history' }),
    ],
  ])('rejects the entire caller array when its last record has a %s', (_label, corrupt) => {
    const supplied: unknown[] = branches([333, 333, 333]).flat();
    supplied[supplied.length - 1] = corrupt(supplied.at(-1) as ReturnType<typeof record>);
    expect(() => build(supplied)).toThrow();
  });

  it('round-trips structured records, preserves caller branch order and keeps fresh turns finding-free', () => {
    const [branchA, branchB, branchC] = branches([2, 2, 2]);
    const assembled = [...branchA!, ...branchB!, ...branchC!];
    const roundTripped = JSON.parse(JSON.stringify(assembled)) as typeof assembled;
    const first = payload(build(roundTripped).encodedContext);
    const reordered = [...branchC!, ...branchA!, ...branchB!];
    const second = payload(build(JSON.parse(JSON.stringify(reordered))).encodedContext);

    expect(first.findings).toEqual(roundTripped.map((item) => ({ ...item, status: 'open' })));
    expect(second.findings).toEqual(reordered.map((item) => ({ ...item, status: 'open' })));
    expect(second.findings).not.toEqual(first.findings);
    expect(payload(build(roundTripped, sharedBase(), 'fresh').encodedContext)).toEqual({
      formatVersion: 1,
      mode: 'fresh',
      base: expect.any(String),
    });
  });
});
