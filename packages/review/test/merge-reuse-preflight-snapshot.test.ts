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

describe('merge group reuse preflight snapshot', () => {
  it('uses one captured comparison head even if the original changes afterward', async () => {
    const { writer, coordinate } = fixture();
    let reads = 0;
    const changingComparison = {
      ...comparison,
      get headSha() {
        reads++;
        return reads === 1 ? groupHead : '9'.repeat(40);
      },
    };
    await expect(coordinate(changingComparison, delivery, source)).resolves.toMatchObject({
      kind: 'published',
      headSha: groupHead,
    });
    expect(reads).toBe(1);
    expect(writer.create).toHaveBeenCalledTimes(1);
  });

  it('uses the validated delivery and source values for scoped decisions', async () => {
    const { writer, coordinate } = fixture();
    let headReads = 0;
    let digestReads = 0;
    const changingDelivery = {
      ...delivery,
      get headSha() {
        headReads++;
        return headReads === 1 ? groupHead : '9'.repeat(40);
      },
    };
    const changingSource = {
      ...source,
      reviewedInputs: {
        ...inputs,
        get effectivePolicyDigest() {
          digestReads++;
          return digestReads === 1 ? inputs.effectivePolicyDigest : '9'.repeat(64);
        },
      },
      mergeGroupInputs: { ...inputs },
    };
    await expect(
      coordinate(
        {
          ...comparison,
          changes: [{ path: 'src/reviewed.ts' }],
        },
        changingDelivery,
        changingSource,
      ),
    ).resolves.toEqual({ kind: 'scoped', headSha: groupHead, agents: ['agent'] });
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('keeps only overlapping agents for a valid dependency change', async () => {
    const { writer, coordinate } = fixture();
    await expect(
      coordinate(
        {
          ...comparison,
          changes: [{ path: 'src/changed.ts' }],
          agents: [
            { id: 'overlap', paths: ['src/changed.ts'] },
            { id: 'other', paths: ['src/other.ts'] },
          ],
        },
        delivery,
        source,
      ),
    ).resolves.toEqual({ kind: 'scoped', headSha: groupHead, agents: ['overlap'] });
    expect(writer.create).not.toHaveBeenCalled();
  });

  it('publishes an unchanged tree once from the captured comparison', async () => {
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
});
