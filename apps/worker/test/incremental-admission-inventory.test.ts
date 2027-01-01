import { createHash } from 'node:crypto';
import type { AdmittedCaptureRead, AdmittedCaptureReader } from '@ctr/db';
import { describe, expect, it, vi } from 'vitest';
import {
  planAdmittedIncrementalComparison,
  readAdmittedSnapshot,
} from '../src/admitted-incremental-comparison.js';

const previous = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const other = 'c'.repeat(40);
const pins = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  runId: '22222222-2222-2222-2222-222222222222',
  repositoryId: '33333333-3333-3333-3333-333333333333',
  pullNumber: 9,
  headSha,
};

function admitted(mergeBaseSha = previous, head = headSha) {
  const row = {
    ...pins,
    headSha: head,
    snapshotId: '44444444-4444-4444-4444-444444444444',
    app: 'review' as const,
    installationId: '55555555-5555-5555-5555-555555555555',
    githubAppId: 2,
  };
  const binding = {
    ...row,
    githubInstallationId: 3,
    githubRepositoryId: 4,
    owner: 'acme',
    repo: 'widget',
  };
  const document = JSON.stringify({
    schemaVersion: 1,
    app: row.app,
    installationId: binding.githubInstallationId,
    repositoryId: binding.githubRepositoryId,
    owner: binding.owner,
    repo: binding.repo,
    pullNumber: row.pullNumber,
    headSha: head,
    baseSha: previous,
    mergeBaseSha,
    files: [
      {
        filename: 'new.ts',
        status: 'renamed',
        sha: 'd'.repeat(40),
        previousFilename: 'old.ts',
        additions: 1,
        deletions: 1,
        changes: 2,
        content: null,
      },
    ],
    diff: 'captured diff',
  });
  const contentHash = createHash('sha256').update(document).digest('hex');
  return { binding, capture: { ...row, document, contentHash } } satisfies AdmittedCaptureRead;
}

function deferredReader() {
  let resolve!: (value: AdmittedCaptureRead) => void;
  const pending = new Promise<AdmittedCaptureRead>((done) => (resolve = done));
  const reader = { read: vi.fn(() => pending), close: vi.fn(async () => {}) };
  return { reader, resolve };
}

function inventory() {
  const findings: { id: string; status: 'open' | 'closed' }[] = [
    { id: 'outside', status: 'open' },
    { id: 'closed', status: 'closed' },
    { id: 'first', status: 'open' },
  ];
  return {
    previousReviewedSha: previous,
    agents: [
      { id: 'old', paths: ['old.ts'] },
      { id: 'unrelated', paths: ['docs.md'] },
      { id: 'new', paths: ['new.ts'] },
    ],
    findings,
  };
}

describe('admitted incremental inventory', () => {
  it('plans from the original rename scopes and open findings while the read is pending', async () => {
    const { reader, resolve } = deferredReader();
    const input = inventory();
    const pending = planAdmittedIncrementalComparison(reader, pins, input);
    expect(reader.read).toHaveBeenCalledOnce();

    input.previousReviewedSha = other;
    input.agents[0]!.paths[0] = 'docs.md';
    input.agents[1]!.paths = ['new.ts'];
    input.agents.pop();
    input.findings[0]!.status = 'closed';
    input.findings[1]!.status = 'open';
    input.findings[2]!.id = 'replacement';
    resolve(admitted());

    const result = await pending;
    expect(result.eligible).toBe(true);
    expect(result.plan).toEqual({
      baseSha: previous,
      headSha,
      agents: ['new', 'old'],
      verifications: [
        { findingId: 'first', headSha },
        { findingId: 'outside', headSha },
      ],
    });
  });

  it('keeps a divergent merge base ineligible even if the caller switches to it', async () => {
    const { reader, resolve } = deferredReader();
    const input = inventory();
    const pending = planAdmittedIncrementalComparison(reader, pins, input);
    input.previousReviewedSha = other;
    const read = admitted(other);
    resolve(read);
    const result = await pending;
    read.binding.headSha = other;
    expect(result.binding.headSha).toBe(headSha);
    expect(result).toMatchObject({
      eligible: false,
      plan: null,
      snapshot: { headSha, mergeBaseSha: other },
    });
  });

  it('keeps each checked binding when a reader reuses one object across heads', async () => {
    const { binding, capture } = admitted();
    const original = { ...binding };
    const next = admitted(previous, other);
    const reader: AdmittedCaptureReader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({ binding, capture })
        .mockResolvedValueOnce({ binding, capture: next.capture }),
      close: vi.fn(async () => {}),
    };
    const first = await readAdmittedSnapshot(reader, pins);
    Object.assign(binding, next.binding);
    const second = await readAdmittedSnapshot(reader, { ...pins, headSha: other });
    binding.owner = 'changed';
    expect(first.binding).toEqual(original);
    expect(second.binding).toEqual(next.binding);
    expect(first.binding.headSha).toBe(first.snapshot.headSha);
    expect(second.binding.headSha).toBe(second.snapshot.headSha);
  });

  it('checks the same binding values it returns and rejects a mismatched head', async () => {
    const { reader, resolve } = deferredReader();
    const { binding, capture } = admitted();
    const readHead = vi.fn().mockReturnValueOnce(headSha).mockReturnValue(other);
    Object.defineProperty(binding, 'headSha', { get: readHead });
    resolve({ binding, capture });
    expect((await readAdmittedSnapshot(reader, pins)).binding.headSha).toBe(headSha);
    expect(readHead).toHaveBeenCalledOnce();
    await expect(readAdmittedSnapshot(reader, pins)).rejects.toThrow(
      'Invalid admitted incremental comparison',
    );
  });

  it('uses own indices even if array iterators omit the inventory', async () => {
    const { reader, resolve } = deferredReader();
    const input = inventory();
    for (const values of [input.agents, input.agents[0]!.paths, input.findings]) {
      Object.defineProperty(values, Symbol.iterator, { value: () => [][Symbol.iterator]() });
    }
    resolve(admitted());
    const result = await planAdmittedIncrementalComparison(reader, pins, input);
    expect(result.plan?.agents).toEqual(['new', 'old']);
    expect(result.plan?.verifications.map(({ findingId }) => findingId)).toEqual([
      'first',
      'outside',
    ]);
  });

  it('rejects sparse and over-budget inventory before requesting a capture', async () => {
    const { reader, resolve } = deferredReader();
    resolve(admitted());
    const input = inventory();
    for (const invalid of [
      { agents: Array.from({ length: 257 }, (_, i) => ({ id: String(i), paths: [] })) },
      {
        findings: Array.from({ length: 10_001 }, (_, i) => ({
          id: String(i),
          status: 'open' as const,
        })),
      },
      {
        agents: [
          { id: 'a', paths: Array.from({ length: 30_000 }, (_, i) => String(i)) },
          ...input.agents,
        ],
      },
      { agents: new Array(1) },
      { findings: new Array(1) },
      { agents: [{ id: 'a', paths: new Array(1) }] },
    ]) {
      await expect(
        planAdmittedIncrementalComparison(reader, pins, { ...input, ...invalid }),
      ).rejects.toThrow();
    }
    expect(reader.read).not.toHaveBeenCalled();
  });

  it('still rejects an invalid original path repaired during the read', async () => {
    const { reader, resolve } = deferredReader();
    const input = inventory();
    input.agents[0]!.paths[0] = '../bad';
    const pending = planAdmittedIncrementalComparison(reader, pins, input);
    input.agents[0]!.paths[0] = 'old.ts';
    resolve(admitted());
    await expect(pending).rejects.toThrow('Invalid incremental review input');
  });

  it('honors cancellation before admission and during a pending read', async () => {
    const { reader, resolve } = deferredReader();
    const before = AbortSignal.abort();
    await expect(
      planAdmittedIncrementalComparison(reader, pins, inventory(), before),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(reader.read).not.toHaveBeenCalled();

    const controller = new AbortController();
    const pending = planAdmittedIncrementalComparison(reader, pins, inventory(), controller.signal);
    expect(reader.read).toHaveBeenCalledWith(
      { tenantId: pins.tenantId, runId: pins.runId, expectedHeadSha: headSha },
      controller.signal,
    );
    controller.abort();
    resolve(admitted());
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
