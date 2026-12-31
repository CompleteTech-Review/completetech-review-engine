import { describe, expect, it, vi } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';
import { createMergeGroupReuseCoordinator } from '../src/merge-group-reuse.js';

const prHead = 'a'.repeat(40);
const tree = 'c'.repeat(40);
const inputs = {
  baseSha: 'd'.repeat(40),
  effectivePolicyDigest: 'e'.repeat(64),
  reviewInputsDigest: 'f'.repeat(64),
};

function group(headSha: string, groupTree = tree) {
  const delivery = {
    action: 'checks_requested' as const,
    installationId: 1,
    repositoryId: 2,
    headSha,
  };
  const source = {
    installationId: 1,
    repositoryId: 2,
    pullRequestNumber: 3,
    runId: 'run-1',
    prHeadSha: prHead,
    prTreeSha: tree,
    mergeGroupHeadSha: headSha,
    mergeGroupTreeSha: groupTree,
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
  const comparison = {
    baseSha: inputs.baseSha,
    headSha,
    prHeadSha: prHead,
    prTreeSha: tree,
    mergeGroupTreeSha: groupTree,
    changes: [{ path: 'unrelated.txt' }],
    agents: [{ id: 'agent', paths: ['src/reviewed.ts'] }],
    reviewedContextDigest: '1'.repeat(64),
    groupContextDigest: '1'.repeat(64),
  };
  return { comparison, delivery, source };
}

function headFor(index: number) {
  return index.toString(16).padStart(40, '0');
}

function writerFixture() {
  let current: CheckRunRecord;
  const writer: CheckRunWriter = {
    create: vi.fn(
      async (request) =>
        (current = {
          id: 11,
          name: request.name,
          headSha: request.head_sha,
          externalId: request.external_id,
          status: 'queued',
          conclusion: null,
          detailsUrl: request.details_url,
        }),
    ),
    get: vi.fn(async () => current),
    update: vi.fn(
      async (_id, request) =>
        (current = {
          ...current,
          status: request.status,
          conclusion: request.status === 'completed' ? request.conclusion : null,
        }),
    ),
  };
  return {
    writer,
    coordinate: createMergeGroupReuseCoordinator(writer, 'https://app.example.test'),
    current: () => current,
    setCurrent: (record: CheckRunRecord) => (current = record),
  };
}

describe('merge group reuse coordinator capacity', () => {
  it('exposes retained capacity and lets the caller explicitly rotate after draining', async () => {
    const { writer, coordinate: oldCoordinator, current, setCurrent } = writerFixture();
    expect(oldCoordinator.isFull()).toBe(false);

    await expect(
      oldCoordinator(
        { ...group(headFor(1)).comparison, changes: [{ path: 'src/reviewed.ts' }] },
        group(headFor(1)).delivery,
        group(headFor(1)).source,
      ),
    ).resolves.toMatchObject({ kind: 'scoped' });
    await expect(
      oldCoordinator(
        { ...group(headFor(2)).comparison, groupContextDigest: '2'.repeat(64) },
        group(headFor(2)).delivery,
        group(headFor(2)).source,
      ),
    ).resolves.toMatchObject({ kind: 'full' });
    const unresolved = group(headFor(3), '9'.repeat(40));
    await expect(
      oldCoordinator(unresolved.comparison, unresolved.delivery, unresolved.source),
    ).resolves.toMatchObject({ kind: 'unresolved' });
    expect(oldCoordinator.isFull()).toBe(false);
    expect(writer.create).not.toHaveBeenCalled();

    for (let index = 1; index < 10_000; index++) {
      const item = group(headFor(index));
      await expect(
        oldCoordinator(item.comparison, item.delivery, item.source),
      ).resolves.toMatchObject({ kind: 'published' });
    }
    expect(oldCoordinator.isFull()).toBe(false);

    let failPending!: (reason: Error) => void;
    const pending = new Promise<CheckRunRecord>((resolve, reject) => {
      failPending = reject;
    });
    vi.mocked(writer.update).mockImplementation(async (_id, request) => {
      if (request.status === 'completed' && current().headSha === headFor(10_000)) return pending;
      const record = current();
      return setCurrent({
        ...record,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
      });
    });
    const last = group(headFor(10_000));
    const lastWrite = oldCoordinator(last.comparison, last.delivery, last.source);
    await vi.waitFor(() => expect(oldCoordinator.isFull()).toBe(true));
    await expect(
      oldCoordinator(last.comparison, last.delivery, last.source),
    ).resolves.toMatchObject({ kind: 'rejected' });
    const other = group(headFor(10_001));
    await expect(
      oldCoordinator(other.comparison, other.delivery, other.source),
    ).resolves.toMatchObject({ kind: 'rejected' });

    const replacement = createMergeGroupReuseCoordinator(writer, 'https://app.example.test');
    expect(replacement.isFull()).toBe(false);
    const clearedGroup = group(headFor(20_000));
    await expect(
      replacement(clearedGroup.comparison, clearedGroup.delivery, clearedGroup.source),
    ).resolves.toMatchObject({ kind: 'published' });

    failPending(new Error('final acknowledgement was lost'));
    await expect(lastWrite).resolves.toMatchObject({ kind: 'write_uncertain' });
    expect(oldCoordinator.isFull()).toBe(true);
  });
});
