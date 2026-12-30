import { describe, expect, it, vi } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';
import { createMergeGroupReuseCoordinator } from '../src/merge-group-reuse.js';

const prHead = 'a'.repeat(40);
const groupHead = 'b'.repeat(40);
const tree = 'c'.repeat(40);
const inputs = {
  baseSha: 'd'.repeat(40),
  effectivePolicyDigest: 'e'.repeat(64),
  reviewInputsDigest: 'f'.repeat(64),
};
const delivery = {
  action: 'checks_requested' as const,
  installationId: 1,
  repositoryId: 2,
  headSha: groupHead,
};
const source = {
  installationId: 1,
  repositoryId: 2,
  pullRequestNumber: 3,
  runId: 'run-1',
  prHeadSha: prHead,
  prTreeSha: tree,
  mergeGroupHeadSha: groupHead,
  mergeGroupTreeSha: tree,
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
  headSha: groupHead,
  prHeadSha: prHead,
  prTreeSha: tree,
  mergeGroupTreeSha: tree,
  changes: [{ path: 'unrelated.txt' }],
  agents: [{ id: 'agent', paths: ['src/reviewed.ts'] }],
  reviewedContextDigest: '1'.repeat(64),
  groupContextDigest: '1'.repeat(64),
};

function fixture() {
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
  };
}

describe('merge group reuse coordinator', () => {
  it('publishes a matching group through its retained reporter', async () => {
    const { writer, coordinate } = fixture();
    await expect(coordinate(comparison, delivery, source)).resolves.toMatchObject({
      kind: 'published',
      headSha: groupHead,
    });
    await expect(coordinate(comparison, delivery, source)).resolves.toMatchObject({
      kind: 'rejected',
    });
    expect(writer.create).toHaveBeenCalledTimes(1);
  });

  it('leaves an unrelated changed tree unresolved without writing', async () => {
    const { writer, coordinate } = fixture();
    await expect(
      coordinate({ ...comparison, mergeGroupTreeSha: '9'.repeat(40) }, delivery, {
        ...source,
        mergeGroupTreeSha: '9'.repeat(40),
      }),
    ).resolves.toMatchObject({ kind: 'unresolved', reason: 'tree-or-inputs-differ' });
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('returns every agent overlapping either side of a rename', async () => {
    const { writer, coordinate } = fixture();
    await expect(
      coordinate(
        {
          ...comparison,
          changes: [{ path: 'src/new.ts', previousPath: 'src/old.ts' }],
          agents: [
            { id: 'old', paths: ['src/old.ts'] },
            { id: 'new', paths: ['src/new.ts'] },
          ],
        },
        delivery,
        source,
      ),
    ).resolves.toEqual({ kind: 'scoped', headSha: groupHead, agents: ['new', 'old'] });
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('requires a full plan when review context changed', async () => {
    const { writer, coordinate } = fixture();
    await expect(
      coordinate({ ...comparison, groupContextDigest: '2'.repeat(64) }, delivery, source),
    ).resolves.toEqual({ kind: 'full', headSha: groupHead });
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('rejects a wrong association before any writer call', async () => {
    const { writer, coordinate } = fixture();
    await expect(
      coordinate(comparison, { ...delivery, repositoryId: 8 }, source),
    ).resolves.toMatchObject({ kind: 'rejected' });
    expect(writer.create).not.toHaveBeenCalled();
    expect(writer.get).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();
  });

  it('keeps an ambiguous writer failure distinct and does not resubmit it', async () => {
    const { writer, coordinate } = fixture();
    vi.mocked(writer.create).mockRejectedValueOnce(new Error('ambiguous transport result'));
    await expect(coordinate(comparison, delivery, source)).resolves.toMatchObject({
      kind: 'write_uncertain',
    });
    await expect(coordinate(comparison, delivery, source)).resolves.toMatchObject({
      kind: 'rejected',
    });
    expect(writer.create).toHaveBeenCalledTimes(1);
  });
});
