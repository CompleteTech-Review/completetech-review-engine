import { describe, expect, it, vi } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';
import { createMergeGroupCheckReporter } from '../src/merge-group-check.js';

const prHead = 'a'.repeat(40);
const groupHead = 'b'.repeat(40);
const tree = 'c'.repeat(40);
const inputs = {
  baseSha: 'd'.repeat(40),
  effectivePolicyDigest: 'e'.repeat(64),
  reviewInputsDigest: 'f'.repeat(64),
};
const event = {
  action: 'checks_requested',
  installationId: 1,
  repositoryId: 2,
  headSha: groupHead,
} as const;
const result = {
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
    status: 'completed',
    conclusion: 'failure',
    output: { title: 'Review', summary: 'Blocking finding', text: 'Details' },
  },
} as const;

function fixture() {
  let current: CheckRunRecord;
  const writer: CheckRunWriter = {
    create: vi.fn(
      async (request) =>
        (current = {
          id: 10,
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
  return { writer, report: createMergeGroupCheckReporter(writer, 'https://app.example.test') };
}

describe('merge group aggregate check', () => {
  it('copies the completed PR conclusion to the merge head without invoking a model', async () => {
    const { writer, report } = fixture();
    const completed = await report(event, result);
    expect(completed).toMatchObject({
      headSha: groupHead,
      status: 'completed',
      conclusion: 'failure',
    });
    expect(writer.create).toHaveBeenCalledWith(
      expect.objectContaining({ head_sha: groupHead }),
      undefined,
    );
    expect(writer.update).toHaveBeenLastCalledWith(
      10,
      expect.objectContaining({
        status: 'completed',
        conclusion: 'failure',
        output: result.check.output,
      }),
      undefined,
    );
    expect(writer.create).toHaveBeenCalledTimes(1);
  });

  it('rejects an equal head tree when the base policy added a mandatory specialist', async () => {
    const { writer, report } = fixture();
    await expect(
      report(event, {
        ...result,
        check: { ...result.check, conclusion: 'success' },
        mergeGroupInputs: {
          ...inputs,
          baseSha: '1'.repeat(40),
          effectivePolicyDigest: '2'.repeat(64),
        },
      }),
    ).rejects.toThrow();
    expect(writer.create).not.toHaveBeenCalled();
    expect(writer.get).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...event, action: 'destroyed' }, result],
    [{ ...event, installationId: 9 }, result],
    [{ ...event, repositoryId: 9 }, result],
    [{ ...event, headSha: 'd'.repeat(40) }, result],
    [event, { ...result, mergeGroupTreeSha: 'd'.repeat(40) }],
    [event, { ...result, prTreeSha: '' }],
    [event, { ...result, reviewedInputs: undefined }],
    [event, { ...result, mergeGroupInputs: { ...inputs, baseSha: '1'.repeat(40) } }],
    [event, { ...result, mergeGroupInputs: { ...inputs, effectivePolicyDigest: '2'.repeat(64) } }],
    [event, { ...result, mergeGroupInputs: { ...inputs, reviewInputsDigest: '3'.repeat(64) } }],
    [event, { ...result, mergeGroupInputs: { ...inputs, reviewInputsDigest: '' } }],
    [event, { ...result, pullRequestNumber: 0 }],
    [event, { ...result, check: { ...result.check, head_sha: groupHead } }],
    [event, { ...result, check: { ...result.check, status: 'queued' } }],
  ])('rejects unverified or mismatched input without any writes', async (delivery, source) => {
    const { writer, report } = fixture();
    await expect(report(delivery, source)).rejects.toThrow();
    expect(writer.create).not.toHaveBeenCalled();
    expect(writer.get).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();
  });

  it('rejects concurrent reports for the same merge group', async () => {
    const { writer, report } = fixture();
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const create = vi.mocked(writer.create).getMockImplementation()!;
    vi.mocked(writer.create).mockImplementation(async (...args) => {
      await wait;
      return create(...args);
    });
    const first = report(event, result);
    await expect(report(event, result)).rejects.toThrow();
    release();
    await first;
    expect(writer.create).toHaveBeenCalledTimes(1);
  });

  it('lets a leased caller rotate before the next group even after an uncertain last write', async () => {
    const { writer, report } = fixture();
    for (let i = 0; i < 9_999; i++) {
      const headSha = i.toString(16).padStart(40, '0');
      await report({ ...event, headSha }, { ...result, mergeGroupHeadSha: headSha });
    }
    expect(report.isFull()).toBe(false);
    vi.mocked(writer.create).mockRejectedValueOnce(new Error('uncertain'));
    const last = report(event, result);
    expect(report.isFull()).toBe(true);
    await expect(last).rejects.toThrow('uncertain');
    expect(report.isFull()).toBe(true);
    await expect(report(event, result)).rejects.toThrow('already attempted');

    const headSha = '9'.repeat(40);
    const next = { ...event, headSha };
    const source = { ...result, mergeGroupHeadSha: headSha };
    await expect(report(next, source)).rejects.toThrow('capacity exceeded');
    expect(writer.create).toHaveBeenCalledTimes(10_000);

    // Only the fresh head has been cleared for publication under its lease.
    const active = report.isFull()
      ? createMergeGroupCheckReporter(writer, 'https://app.example.test')
      : report;
    await expect(active(next, source)).resolves.toMatchObject({ headSha, status: 'completed' });
    expect(writer.create).toHaveBeenCalledTimes(10_001);
  });

  it('stops after an uncertain create or failed read', async () => {
    const a = fixture();
    vi.mocked(a.writer.create).mockRejectedValue(new Error('uncertain'));
    await expect(a.report(event, result)).rejects.toThrow('uncertain');
    expect(a.writer.update).not.toHaveBeenCalled();
    await expect(a.report(event, result)).rejects.toThrow('already attempted');
    expect(a.writer.create).toHaveBeenCalledTimes(1);
    const b = fixture();
    vi.mocked(b.writer.get).mockRejectedValue(new Error('read failed'));
    await expect(b.report(event, result)).rejects.toThrow('read failed');
    expect(b.writer.update).not.toHaveBeenCalled();
  });
});
