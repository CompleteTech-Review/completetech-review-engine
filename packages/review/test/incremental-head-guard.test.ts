import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema } from '@ctr/core';
import {
  runIncrementalWorkflowSmokeWithHeadGuard,
  type IncrementalHeadScope,
} from '../src/incremental-head-guard.js';

const document = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-incremental-v1.json', import.meta.url),
    'utf8',
  ),
) as unknown;
const pin = createHash('sha256')
  .update(JSON.stringify(WorkflowDocumentSchema.parse(document)))
  .digest('hex');
const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const nextSha = 'c'.repeat(40);
const scope: IncrementalHeadScope = {
  tenantId: 'tenant-a',
  repository: 'owner/repo',
  pullRequestNumber: 17,
};
const input = (findings = [{ id: 'finding-1', status: 'open' as const }]) => ({
  baseSha,
  headSha,
  changes: [{ path: 'new.ts', previousPath: 'old.ts' }],
  agents: [
    { id: 'old', paths: ['old.ts'] },
    { id: 'new', paths: ['new.ts'] },
    { id: 'unrelated', paths: ['elsewhere.ts'] },
  ],
  findings,
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function setup(heads: string[]) {
  let index = 0;
  const reader = {
    readCurrentHead: vi.fn(async (receivedScope: IncrementalHeadScope) => {
      expect(receivedScope).toEqual(scope);
      const head = heads[Math.min(index, heads.length - 1)]!;
      index += 1;
      return head;
    }),
  };
  const handlers = {
    specialist: vi.fn(async (request: { agentId: string; headSha: string }) => ({
      ...request,
      status: 'completed' as const,
    })),
    verify: vi.fn(async (request: { findingId: string; headSha: string }) => ({
      ...request,
      status: 'open' as const,
    })),
  };
  return { reader, handlers };
}

const run = (fixture: ReturnType<typeof setup>, findings?: Parameters<typeof input>[0]) =>
  runIncrementalWorkflowSmokeWithHeadGuard(
    document,
    pin,
    input(findings),
    fixture.handlers,
    scope,
    fixture.reader,
  );

describe('incremental workflow smoke head guard', () => {
  it('stops dispatch after a push during a specialist and withholds verifications', async () => {
    const releaseSpecialist = deferred<{
      agentId: string;
      headSha: string;
      status: 'completed';
    }>();
    const fixture = setup([headSha, headSha, nextSha, nextSha]);
    fixture.handlers.specialist.mockImplementationOnce(() => releaseSpecialist.promise);
    const pending = run(fixture);
    await vi.waitFor(() => expect(fixture.handlers.specialist).toHaveBeenCalledTimes(1));
    releaseSpecialist.resolve({ agentId: 'new', headSha, status: 'completed' });
    const result = await pending;

    expect(fixture.reader.readCurrentHead).toHaveBeenCalledTimes(4);
    expect(fixture.handlers.specialist).toHaveBeenCalledTimes(1);
    expect(fixture.handlers.verify).not.toHaveBeenCalled();
    expect(result.outcome).toBe('failed');
    expect(result.verifications).toEqual([]);
    expect(result.graph.prevented).toContain('finish');
  });

  it('stops between unchanged-path verifications after the head moves', async () => {
    const fixture = setup([headSha, headSha, headSha, headSha, nextSha]);
    const result = await run(fixture, [
      { id: 'finding-a', status: 'open' },
      { id: 'finding-b', status: 'open' },
    ]);

    expect(fixture.reader.readCurrentHead).toHaveBeenCalledTimes(6);
    expect(fixture.handlers.specialist).toHaveBeenCalledTimes(2);
    expect(fixture.handlers.verify).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe('failed');
    expect(result.verifications).toEqual([]);
    expect(result.graph.prevented).toContain('finish');
  });

  it('withholds all verification outcomes when the head moves during the last verification', async () => {
    const releaseLast = deferred<{ findingId: string; headSha: string; status: 'open' }>();
    const fixture = setup([headSha, headSha, headSha, headSha, headSha, nextSha]);
    fixture.handlers.verify
      .mockImplementationOnce(async (request) => ({ ...request, status: 'open' as const }))
      .mockImplementationOnce(() => releaseLast.promise);
    const pending = run(fixture, [
      { id: 'finding-a', status: 'open' },
      { id: 'finding-b', status: 'open' },
    ]);
    await vi.waitFor(() => expect(fixture.handlers.verify).toHaveBeenCalledTimes(2));
    releaseLast.resolve({ findingId: 'finding-b', headSha, status: 'open' });
    const result = await pending;

    expect(fixture.reader.readCurrentHead).toHaveBeenCalledTimes(6);
    expect(fixture.handlers.specialist).toHaveBeenCalledTimes(2);
    expect(fixture.handlers.verify).toHaveBeenCalledTimes(2);
    expect(result.outcome).toBe('failed');
    expect(result.verifications).toEqual([]);
    expect(result.graph.prevented).toContain('finish');
  });

  it('completes a stable rename with exact scoped calls', async () => {
    const fixture = setup(Array(7).fill(headSha));
    const result = await run(fixture);

    expect(fixture.reader.readCurrentHead).toHaveBeenCalledTimes(5);
    expect(fixture.handlers.specialist.mock.calls.map(([request]) => request.agentId)).toEqual([
      'new',
      'old',
    ]);
    expect(fixture.handlers.verify).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe('completed');
    expect(result.verifications).toEqual([{ findingId: 'finding-1', headSha, status: 'open' }]);
  });

  it('does no specialist or verifier work when the initial head read mismatches', async () => {
    const fixture = setup([nextSha, nextSha]);
    const result = await run(fixture);

    expect(fixture.reader.readCurrentHead).toHaveBeenCalledTimes(2);
    expect(fixture.handlers.specialist).not.toHaveBeenCalled();
    expect(fixture.handlers.verify).not.toHaveBeenCalled();
    expect(result.outcome).toBe('failed');
    expect(result.verifications).toEqual([]);
    expect(result.graph.prevented).toContain('finish');
  });
});
