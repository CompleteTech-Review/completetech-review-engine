import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runFusionTurnProjection } from '../src/fusion-turn-projection.js';
import type { FusionTurnRequest } from '../src/fusion-rubric-runner.js';

const firstHead = 'a'.repeat(40);
const replacementHead = 'b'.repeat(40);

const manifest = (key: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../schemas/specialists/agent-${key}.v1.json`, import.meta.url),
      'utf8',
    ),
  );

const input = (rubricLabel: string) => {
  const manifests = [manifest('clean-code'), manifest('test-pilot')];
  return {
    manifests,
    mandatory: [] as string[],
    risk: 'low',
    sharedContext: `synthetic diff for ${rubricLabel}`,
    rubrics: manifests.map(
      (item: { key: string; rubricRef: { key: string; version: string } }) => ({
        agentKey: item.key,
        ref: item.rubricRef,
        text: `${rubricLabel}: ${item.key}`,
      }),
    ),
  };
};

const finding = (agentId: string, headSha: string) => ({
  id: `${agentId}-${headSha[0]}-finding`,
  fingerprint: `${agentId}-${headSha[0]}-fingerprint`,
  agentId,
  title: `${agentId} finding`,
  body: 'Synthetic evidence.',
  severity: 'medium',
  evidenceLevel: 'static_tool',
  confidence: 0.9,
  file: 'src/example.ts',
  line: 3,
  status: 'open',
  headSha,
});

const successful = (headSha: string) => ({
  results: [
    { agentId: 'clean-code', status: 'success' as const },
    { agentId: 'test-pilot', status: 'success' as const },
  ],
  findings: [
    { owner: 'clean-code', finding: finding('clean-code', headSha) },
    { owner: 'test-pilot', finding: finding('test-pilot', headSha) },
  ],
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('fusion cancellation and immediate replay', () => {
  it('detaches a cancelled turn whose valid response arrives after its replacement', async () => {
    const oldResponse = deferred<ReturnType<typeof successful>>();
    const replacementResponse = deferred<ReturnType<typeof successful>>();
    const oldCaptured = deferred<FusionTurnRequest>();
    const replacementCaptured = deferred<FusionTurnRequest>();
    const oldController = new AbortController();
    const oldTurn = vi.fn((request: FusionTurnRequest) => {
      oldCaptured.resolve(request);
      return oldResponse.promise;
    });
    const replacementTurn = vi.fn((request: FusionTurnRequest) => {
      replacementCaptured.resolve(request);
      return replacementResponse.promise;
    });

    const oldOutcome = runFusionTurnProjection(
      input('first attempt'),
      firstHead,
      oldTurn,
      oldController.signal,
    );
    const oldRequest = await oldCaptured.promise;
    oldController.abort(new Error('cancelled attempt'));

    const replacementOutcome = runFusionTurnProjection(
      input('replacement attempt'),
      replacementHead,
      replacementTurn,
    );
    const replacementRequest = await replacementCaptured.promise;
    replacementResponse.resolve(successful(replacementHead));
    const replacementRecords = await replacementOutcome;

    oldResponse.resolve(successful(firstHead));
    await expect(oldOutcome).rejects.toThrow('cancelled attempt');

    expect(oldTurn).toHaveBeenCalledOnce();
    expect(replacementTurn).toHaveBeenCalledOnce();
    expect(oldRequest.sections.map(({ rubric }) => rubric)).toEqual([
      'first attempt: clean-code',
      'first attempt: test-pilot',
    ]);
    expect(replacementRequest.sections.map(({ rubric }) => rubric)).toEqual([
      'replacement attempt: clean-code',
      'replacement attempt: test-pilot',
    ]);
    expect(
      replacementRecords.map(({ agentId, findings }) => [agentId, findings[0]?.headSha]),
    ).toEqual([
      ['clean-code', replacementHead],
      ['test-pilot', replacementHead],
    ]);
  });

  it('runs a replacement with a missing section without borrowing the cancelled response', async () => {
    const oldResponse = deferred<ReturnType<typeof successful>>();
    const oldCaptured = deferred<void>();
    const controller = new AbortController();
    const oldTurn = vi.fn(() => {
      oldCaptured.resolve();
      return oldResponse.promise;
    });
    const retryTurn = vi.fn(async () => ({
      results: [{ agentId: 'clean-code', status: 'success' as const }],
      findings: [{ owner: 'clean-code', finding: finding('clean-code', replacementHead) }],
    }));

    const cancelled = runFusionTurnProjection(
      input('cancelled'),
      firstHead,
      oldTurn,
      controller.signal,
    );
    await oldCaptured.promise;
    controller.abort(new Error('cancelled attempt'));
    const retryRecords = await runFusionTurnProjection(input('retry'), replacementHead, retryTurn);
    oldResponse.resolve(successful(firstHead));

    await expect(cancelled).rejects.toThrow('cancelled attempt');
    expect(oldTurn).toHaveBeenCalledOnce();
    expect(retryTurn).toHaveBeenCalledOnce();
    expect(
      retryRecords.map(({ agentId, status, findings }) => [agentId, status, findings.length]),
    ).toEqual([
      ['clean-code', 'success', 1],
      ['test-pilot', 'missing', 0],
    ]);
    expect(retryRecords[0]!.findings[0]!.headSha).toBe(replacementHead);
  });

  it('does not invoke a turn when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('aborted before invocation'));
    const turn = vi.fn(async () => successful(firstHead));

    await expect(
      runFusionTurnProjection(input('pre-aborted'), firstHead, turn, controller.signal),
    ).rejects.toThrow('aborted before invocation');
    expect(turn).not.toHaveBeenCalled();
  });

  it('keeps simultaneous groups independent when they share agent keys', async () => {
    const leftResponse = deferred<ReturnType<typeof successful>>();
    const rightResponse = deferred<ReturnType<typeof successful>>();
    const leftCaptured = deferred<FusionTurnRequest>();
    const rightCaptured = deferred<FusionTurnRequest>();
    const leftTurn = vi.fn((request: FusionTurnRequest) => {
      leftCaptured.resolve(request);
      return leftResponse.promise;
    });
    const rightTurn = vi.fn((request: FusionTurnRequest) => {
      rightCaptured.resolve(request);
      return rightResponse.promise;
    });

    const leftOutcome = runFusionTurnProjection(input('left group'), firstHead, leftTurn);
    const rightOutcome = runFusionTurnProjection(input('right group'), replacementHead, rightTurn);
    const [leftRequest, rightRequest] = await Promise.all([
      leftCaptured.promise,
      rightCaptured.promise,
    ]);
    rightResponse.resolve(successful(replacementHead));
    leftResponse.resolve(successful(firstHead));
    const [leftRecords, rightRecords] = await Promise.all([leftOutcome, rightOutcome]);

    expect(leftTurn).toHaveBeenCalledOnce();
    expect(rightTurn).toHaveBeenCalledOnce();
    expect(leftRequest.sections.map(({ rubric }) => rubric)).toEqual([
      'left group: clean-code',
      'left group: test-pilot',
    ]);
    expect(rightRequest.sections.map(({ rubric }) => rubric)).toEqual([
      'right group: clean-code',
      'right group: test-pilot',
    ]);
    expect(
      leftRecords.every((record) => record.findings.every(({ headSha }) => headSha === firstHead)),
    ).toBe(true);
    expect(
      rightRecords.every((record) =>
        record.findings.every(({ headSha }) => headSha === replacementHead),
      ),
    ).toBe(true);
    expect(leftRecords.map(({ agentId }) => agentId)).toEqual(['clean-code', 'test-pilot']);
    expect(rightRecords.map(({ agentId }) => agentId)).toEqual(['clean-code', 'test-pilot']);
  });
});
