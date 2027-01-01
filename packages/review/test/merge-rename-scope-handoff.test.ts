import { describe, expect, it, vi } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';
import { planMergeGroupReview } from '../src/merge-group-plan.js';
import { createMergeGroupScopedExecution } from '../src/merge-group-scoped-execution.js';

const baseSha = '1'.repeat(40);
const prHead = '2'.repeat(40);
const groupHead = '3'.repeat(40);
const treeSha = '4'.repeat(40);
const policyDigest = '5'.repeat(64);
const inputsDigest = '6'.repeat(64);
const reviewedContextDigest = '7'.repeat(64);
const driftedContextDigest = '8'.repeat(64);

const reviewInputs = {
  baseSha,
  effectivePolicyDigest: policyDigest,
  reviewInputsDigest: inputsDigest,
};

const delivery = {
  action: 'checks_requested' as const,
  installationId: 101,
  repositoryId: 202,
  headSha: groupHead,
};

const source = {
  installationId: 101,
  repositoryId: 202,
  pullRequestNumber: 303,
  runId: 'rename-handoff-run-1',
  prHeadSha: prHead,
  prTreeSha: treeSha,
  mergeGroupHeadSha: groupHead,
  mergeGroupTreeSha: treeSha,
  reviewedInputs: reviewInputs,
  mergeGroupInputs: reviewInputs,
  check: {
    name: AGGREGATE_CHECK_NAME,
    head_sha: prHead,
    status: 'completed' as const,
    conclusion: 'success' as const,
    output: { title: 'Review passed', summary: 'No findings', text: 'Synthetic baseline result' },
  },
};

const agents = [
  { id: 'old-only', paths: ['src/old-scope/handler.ts'] },
  { id: 'new-only', paths: ['src/new-scope/handler.ts'] },
  { id: 'both-names', paths: ['src/old-scope/handler.ts', 'src/new-scope/handler.ts'] },
  { id: 'neither', paths: ['docs/unrelated.md'] },
];

const renameComparison = {
  baseSha,
  headSha: groupHead,
  prHeadSha: prHead,
  prTreeSha: treeSha,
  mergeGroupTreeSha: treeSha,
  changes: [{ path: 'src/new-scope/handler.ts', previousPath: 'src/old-scope/handler.ts' }],
  agents,
  reviewedContextDigest,
  groupContextDigest: reviewedContextDigest,
};

function createRecordingFixture(specialist: Parameters<typeof createMergeGroupScopedExecution>[2]) {
  let current: CheckRunRecord;
  const createdHeads: string[] = [];
  const writer: CheckRunWriter = {
    create: vi.fn(async (request) => {
      createdHeads.push(request.head_sha);
      current = {
        id: 500,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        status: 'queued',
        conclusion: null,
        detailsUrl: request.details_url,
      };
      return current;
    }),
    get: vi.fn(async () => current),
    update: vi.fn(async (_id, request) => {
      current = {
        ...current,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
      };
      return current;
    }),
  };

  return {
    writer,
    createdHeads,
    execute: createMergeGroupScopedExecution(writer, 'https://app.example.test', specialist),
  };
}

describe('merge rename scope handoff', () => {
  it('plans and executes the deduplicated rename roster once per agent without publishing', async () => {
    const plan = planMergeGroupReview({
      baseSha: renameComparison.baseSha,
      headSha: renameComparison.headSha,
      changes: renameComparison.changes,
      agents: renameComparison.agents,
      reviewedContextDigest: renameComparison.reviewedContextDigest,
      groupContextDigest: renameComparison.groupContextDigest,
    });
    expect(plan).toEqual({
      kind: 'scoped',
      headSha: groupHead,
      agents: ['both-names', 'new-only', 'old-only'],
    });

    const specialist = vi.fn(async ({ agentId, headSha }) => ({ agentId, headSha }));
    const { writer, createdHeads, execute } = createRecordingFixture(specialist);

    await expect(execute(renameComparison, delivery, source)).resolves.toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [
        { agentId: 'both-names', headSha: groupHead },
        { agentId: 'new-only', headSha: groupHead },
        { agentId: 'old-only', headSha: groupHead },
      ],
      unfinished: [],
    });

    expect(specialist).toHaveBeenCalledTimes(3);
    expect(specialist.mock.calls.map(([request]) => request.agentId)).toEqual([
      'both-names',
      'new-only',
      'old-only',
    ]);
    expect(specialist.mock.calls.every(([request]) => request.headSha === groupHead)).toBe(true);
    expect(createdHeads).toEqual([]);
    expect(writer.create).not.toHaveBeenCalled();
    expect(writer.get).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();
  });

  it('reuses the PR result without specialist callbacks when a change lies outside all scopes', async () => {
    const outsideComparison = {
      ...renameComparison,
      changes: [{ path: 'notes/outside.md' }],
    };

    expect(
      planMergeGroupReview({
        baseSha: outsideComparison.baseSha,
        headSha: outsideComparison.headSha,
        changes: outsideComparison.changes,
        agents: outsideComparison.agents,
        reviewedContextDigest: outsideComparison.reviewedContextDigest,
        groupContextDigest: outsideComparison.groupContextDigest,
      }),
    ).toEqual({ kind: 'reuse', headSha: groupHead });

    const specialist = vi.fn(async ({ agentId, headSha }) => ({ agentId, headSha }));
    const { writer, createdHeads, execute } = createRecordingFixture(specialist);

    const result = await execute(outsideComparison, delivery, source);
    expect(result).toMatchObject({
      kind: 'published',
      headSha: groupHead,
      check: {
        name: AGGREGATE_CHECK_NAME,
        headSha: groupHead,
        status: 'completed',
        conclusion: 'success',
      },
    });

    expect(specialist).not.toHaveBeenCalled();
    expect(createdHeads).toEqual([groupHead]);
    expect(writer.create).toHaveBeenCalledTimes(1);
    expect(writer.update).toHaveBeenCalledTimes(2);
  });

  it('routes to full review without scoped dispatch when only the context digest changes', async () => {
    const driftedComparison = {
      ...renameComparison,
      groupContextDigest: driftedContextDigest,
    };

    expect(
      planMergeGroupReview({
        baseSha: driftedComparison.baseSha,
        headSha: driftedComparison.headSha,
        changes: driftedComparison.changes,
        agents: driftedComparison.agents,
        reviewedContextDigest: driftedComparison.reviewedContextDigest,
        groupContextDigest: driftedComparison.groupContextDigest,
      }),
    ).toEqual({ kind: 'full', headSha: groupHead });

    const specialist = vi.fn(async ({ agentId, headSha }) => ({ agentId, headSha }));
    const { writer, createdHeads, execute } = createRecordingFixture(specialist);

    await expect(execute(driftedComparison, delivery, source)).resolves.toEqual({
      kind: 'full',
      headSha: groupHead,
    });

    expect(specialist).not.toHaveBeenCalled();
    expect(createdHeads).toEqual([]);
    expect(writer.create).not.toHaveBeenCalled();
    expect(writer.get).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();
  });

  it('records a failing required renamed-path agent as unfinished and does not report a check', async () => {
    const specialist = vi.fn(async ({ agentId, headSha }) => {
      if (agentId === 'new-only') throw new Error('renamed-path agent failed');
      return { agentId, headSha };
    });
    const { writer, createdHeads, execute } = createRecordingFixture(specialist);

    await expect(execute(renameComparison, delivery, source)).resolves.toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [
        { agentId: 'both-names', headSha: groupHead },
        { agentId: 'old-only', headSha: groupHead },
      ],
      unfinished: [{ agentId: 'new-only', reason: 'failed' }],
    });

    expect(specialist).toHaveBeenCalledTimes(3);
    expect(createdHeads).toEqual([]);
    expect(writer.create).not.toHaveBeenCalled();
    expect(writer.get).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();
  });
});
