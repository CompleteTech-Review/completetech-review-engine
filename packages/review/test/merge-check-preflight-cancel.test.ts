import { describe, expect, it, vi } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';
import {
  createMergeGroupCheckReporter,
  MergeGroupPublicationUncertainError,
} from '../src/merge-group-check.js';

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

describe('merge group check cancellation preflight', () => {
  it('rejects a pre-cancelled delivery without reserving its group attempt', async () => {
    const { writer, report } = fixture();
    const controller = new AbortController();
    controller.abort();

    await expect(report(event, result, controller.signal)).rejects.toThrow();
    expect(report.isFull()).toBe(false);
    expect(writer.create).not.toHaveBeenCalled();
    expect(writer.get).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();

    await expect(report(event, result)).resolves.toMatchObject({
      headSha: groupHead,
      status: 'completed',
      conclusion: 'failure',
    });
    expect(writer.create).toHaveBeenCalledTimes(1);
  });

  it('does not count pre-cancellation against remaining capacity', async () => {
    const { writer, report } = fixture();
    for (let i = 0; i < 9_999; i++) {
      const headSha = i.toString(16).padStart(40, '0');
      await report({ ...event, headSha }, { ...result, mergeGroupHeadSha: headSha });
    }
    const controller = new AbortController();
    controller.abort();

    await expect(report(event, result, controller.signal)).rejects.toThrow();
    expect(report.isFull()).toBe(false);
    await expect(report(event, result)).resolves.toMatchObject({ headSha: groupHead });
    expect(report.isFull()).toBe(true);
    expect(writer.create).toHaveBeenCalledTimes(10_000);
  });

  it('keeps a duplicate guard while the first writer call is in flight', async () => {
    const { writer, report } = fixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const create = vi.mocked(writer.create).getMockImplementation()!;
    vi.mocked(writer.create).mockImplementation(async (...args) => {
      await gate;
      return create(...args);
    });
    const first = report(event, result);
    await expect(report(event, result)).rejects.toThrow('already attempted');
    release();
    await first;
    expect(writer.create).toHaveBeenCalledTimes(1);
  });

  it('keeps cancellation during create uncertain and blocks a duplicate', async () => {
    const { writer, report } = fixture();
    const controller = new AbortController();
    vi.mocked(writer.create).mockImplementationOnce(async () => {
      controller.abort();
      throw new Error('request cancelled after dispatch');
    });

    await expect(report(event, result, controller.signal)).rejects.toBeInstanceOf(
      MergeGroupPublicationUncertainError,
    );
    await expect(report(event, result)).rejects.toThrow('already attempted');
    expect(writer.create).toHaveBeenCalledTimes(1);
  });

  it('keeps cancellation after queue uncertain without starting the check', async () => {
    const { writer, report } = fixture();
    const controller = new AbortController();
    vi.mocked(writer.create).mockImplementationOnce(async (request) => {
      const created = {
        id: 10,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        status: 'queued' as const,
        conclusion: null,
        detailsUrl: request.details_url,
      };
      controller.abort();
      return created;
    });

    await expect(report(event, result, controller.signal)).rejects.toBeInstanceOf(
      MergeGroupPublicationUncertainError,
    );
    expect(writer.create).toHaveBeenCalledTimes(1);
    expect(writer.get).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();
  });

  it('keeps cancellation during start uncertain and does not dispatch the update', async () => {
    const { writer, report } = fixture();
    const controller = new AbortController();
    vi.mocked(writer.get).mockImplementationOnce(async () => {
      controller.abort();
      return {
        id: 10,
        name: AGGREGATE_CHECK_NAME,
        headSha: groupHead,
        externalId: 'run:run-1',
        status: 'queued',
        conclusion: null,
        detailsUrl: 'https://app.example.test/dashboard/runs/run-1',
      };
    });

    await expect(report(event, result, controller.signal)).rejects.toBeInstanceOf(
      MergeGroupPublicationUncertainError,
    );
    expect(writer.create).toHaveBeenCalledTimes(1);
    expect(writer.get).toHaveBeenCalledTimes(1);
    expect(writer.update).not.toHaveBeenCalled();
  });
});
