import { describe, expect, it, vi } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';
import { createMergeGroupScopedExecution } from '../src/merge-group-scoped-execution.js';

const prHead = 'a'.repeat(40);
const prTree = 'b'.repeat(40);
const baseSha = 'c'.repeat(40);
const firstHead = 'd'.repeat(40);
const middleHead = 'e'.repeat(40);
const thirdHead = 'f'.repeat(40);
const middleTree = '1'.repeat(40);
const policyTree = '2'.repeat(40);
const inputs = {
  baseSha,
  effectivePolicyDigest: '3'.repeat(64),
  reviewInputsDigest: '4'.repeat(64),
};
const contextDigest = '5'.repeat(64);
const deliveryBase = { action: 'checks_requested' as const, installationId: 1, repositoryId: 2 };

function fixture() {
  const records = new Map<number, CheckRunRecord>();
  let nextId = 1;
  const writer: CheckRunWriter = {
    create: vi.fn(async (request) => {
      const record: CheckRunRecord = {
        id: nextId++,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        status: 'queued',
        conclusion: null,
        detailsUrl: request.details_url,
      };
      records.set(record.id, record);
      return record;
    }),
    get: vi.fn(async (id) => records.get(id)!),
    update: vi.fn(async (id, request) => {
      const previous = records.get(id)!;
      const record: CheckRunRecord = {
        ...previous,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
      };
      records.set(id, record);
      return record;
    }),
  };
  const specialist = vi.fn(async ({ agentId, headSha }: { agentId: string; headSha: string }) => ({
    agentId,
    headSha,
  }));
  return {
    writer,
    specialist,
    records,
    execute: createMergeGroupScopedExecution(writer, 'https://app.example.test', specialist),
  };
}

function delivery(headSha: string) {
  return { ...deliveryBase, headSha };
}

function source(headSha: string, treeSha: string) {
  return {
    installationId: 1,
    repositoryId: 2,
    pullRequestNumber: 3,
    runId: 'run-merge-sequence',
    prHeadSha: prHead,
    prTreeSha: prTree,
    mergeGroupHeadSha: headSha,
    mergeGroupTreeSha: treeSha,
    reviewedInputs: inputs,
    mergeGroupInputs: inputs,
    check: {
      name: AGGREGATE_CHECK_NAME,
      head_sha: prHead,
      status: 'completed' as const,
      conclusion: 'failure' as const,
      output: { title: 'Review', summary: 'Blocking finding', text: 'Details' },
    },
  };
}

function comparison(headSha: string, treeSha: string, changedPath: string) {
  return {
    baseSha,
    headSha,
    prHeadSha: prHead,
    prTreeSha: prTree,
    mergeGroupTreeSha: treeSha,
    changes: [{ path: changedPath }],
    agents: [
      { id: 'shared-dependency', paths: ['deps/runtime.lock', 'deps/policy.yml'] },
      { id: 'runtime-only', paths: ['deps/runtime.lock'] },
      { id: 'policy-only', paths: ['deps/policy.yml'] },
      { id: 'unaffected', paths: ['src/feature.ts'] },
    ],
    reviewedContextDigest: contextDigest,
    groupContextDigest: contextDigest,
  };
}

describe('merge head rebuild sequence', () => {
  it('publishes on the first and restored third heads, scopes the changed middle head, and rejects a delayed replay', async () => {
    const { execute, writer, specialist, records } = fixture();
    const firstDelivery = delivery(firstHead);
    const firstSource = source(firstHead, prTree);
    const firstComparison = comparison(firstHead, prTree, 'docs/unrelated.md');

    const first = await execute(firstComparison, firstDelivery, firstSource);
    expect(first).toMatchObject({
      kind: 'published',
      headSha: firstHead,
      check: { headSha: firstHead, status: 'completed', conclusion: 'failure' },
    });

    const middle = await execute(
      comparison(middleHead, middleTree, 'deps/runtime.lock'),
      delivery(middleHead),
      source(middleHead, middleTree),
    );
    expect(middle).toEqual({
      kind: 'scoped',
      headSha: middleHead,
      completed: [
        { agentId: 'runtime-only', headSha: middleHead },
        { agentId: 'shared-dependency', headSha: middleHead },
      ],
      unfinished: [],
    });

    const third = await execute(
      comparison(thirdHead, prTree, 'docs/another-unrelated.md'),
      delivery(thirdHead),
      source(thirdHead, prTree),
    );
    expect(third).toMatchObject({
      kind: 'published',
      headSha: thirdHead,
      check: { headSha: thirdHead, status: 'completed', conclusion: 'failure' },
    });

    const delayedFirst = await execute(firstComparison, firstDelivery, firstSource);
    expect(delayedFirst).toEqual({
      kind: 'rejected',
      reason: 'reporter rejected the publication preflight',
    });

    expect(specialist.mock.calls.map(([request]) => [request.agentId, request.headSha])).toEqual([
      ['runtime-only', middleHead],
      ['shared-dependency', middleHead],
    ]);
    expect(vi.mocked(writer.create).mock.calls.map(([request]) => request.head_sha)).toEqual([
      firstHead,
      thirdHead,
    ]);
    expect(writer.create).toHaveBeenCalledTimes(2);
    expect(writer.get).toHaveBeenCalledTimes(4);
    expect(vi.mocked(writer.get).mock.calls.map(([id]) => records.get(id)?.headSha)).toEqual([
      firstHead,
      firstHead,
      thirdHead,
      thirdHead,
    ]);
    expect(writer.update).toHaveBeenCalledTimes(4);
    expect(
      [...records.values()].map(({ headSha, status, conclusion }) => ({
        headSha,
        status,
        conclusion,
      })),
    ).toEqual([
      { headSha: firstHead, status: 'completed', conclusion: 'failure' },
      { headSha: thirdHead, status: 'completed', conclusion: 'failure' },
    ]);
    expect(
      vi
        .mocked(writer.update)
        .mock.calls.map(([id, request]) => [records.get(id)?.headSha, request.status]),
    ).toEqual([
      [firstHead, 'in_progress'],
      [firstHead, 'completed'],
      [thirdHead, 'in_progress'],
      [thirdHead, 'completed'],
    ]);
  });

  it('requires a full review when policy changes even if a changed path matches specialists', async () => {
    const { execute, writer, specialist } = fixture();
    const changedPolicyInputs = {
      ...inputs,
      effectivePolicyDigest: '6'.repeat(64),
    };
    const policyHead = '7'.repeat(40);

    await expect(
      execute(comparison(policyHead, policyTree, 'deps/policy.yml'), delivery(policyHead), {
        ...source(policyHead, policyTree),
        mergeGroupInputs: changedPolicyInputs,
      }),
    ).resolves.toEqual({ kind: 'full', headSha: policyHead });
    expect(specialist).not.toHaveBeenCalled();
    expect(writer.create).not.toHaveBeenCalled();
    expect(writer.get).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();
  });
});
