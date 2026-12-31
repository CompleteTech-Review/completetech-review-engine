import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema } from '@ctr/core';
import { runIncrementalWorkflowSmoke } from '../src/incremental-workflow-smoke.js';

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
const input = {
  baseSha,
  headSha,
  changes: [{ path: 'new.ts', previousPath: 'old.ts' }],
  agents: [
    { id: 'old-path-specialist', paths: ['old.ts'] },
    { id: 'new-path-specialist', paths: ['new.ts'] },
    { id: 'both-path-specialist', paths: ['old.ts', 'new.ts'] },
    { id: 'unrelated-specialist', paths: ['elsewhere.ts'] },
  ],
  findings: [
    { id: 'first-open', status: 'open' as const },
    { id: 'closed-sibling', status: 'closed' as const },
    { id: 'second-open', status: 'open' as const },
    { id: 'third-open', status: 'open' as const },
  ],
};
type VerificationResponse = {
  findingId: string;
  headSha: string;
  status: 'open' | 'closed';
};
type Handlers = ReturnType<typeof handlers>;

function handlers() {
  return {
    specialist: vi.fn(async (request: { agentId: string; headSha: string }) => ({
      ...request,
      status: 'completed' as const,
    })),
    verify: vi.fn(
      async (request: { findingId: string; headSha: string }): Promise<VerificationResponse> => ({
        ...request,
        status: 'open',
      }),
    ),
  };
}

const specialistIds = ['both-path-specialist', 'new-path-specialist', 'old-path-specialist'];
const findingIds = ['first-open', 'second-open', 'third-open'];
const specialistCalls = (ids: string[]) => ids.map((agentId) => ({ agentId, headSha }));
const verificationCalls = (ids: string[]) => ids.map((findingId) => ({ findingId, headSha }));

function failSpecialistAt(injected: Handlers, position: number, fault: number) {
  injected.specialist.mockImplementation(async (request) => {
    const index = specialistIds.indexOf(request.agentId);
    if (index === position) {
      if (fault === 0) throw new Error('specialist unavailable');
      return {
        ...request,
        ...(fault === 1 ? { headSha: baseSha } : { agentId: 'wrong-specialist' }),
        status: 'completed' as const,
      };
    }
    return { ...request, status: 'completed' as const };
  });
}

function failVerifierAt(injected: Handlers, position: number, fault: number) {
  injected.verify.mockImplementation(async (request) => {
    const index = findingIds.indexOf(request.findingId);
    if (index === position) {
      if (fault === 0) throw new Error('verifier unavailable');
      return {
        ...request,
        ...(fault === 1 ? { headSha: baseSha } : { findingId: 'wrong-finding' }),
        status: 'closed' as const,
      };
    }
    return { ...request, status: 'open' as const };
  });
}

async function expectFailedAndCleanRerun(
  injected: Handlers,
  expectedSpecialists: string[],
  expectedFindings: string[],
) {
  const failed = await runIncrementalWorkflowSmoke(document, pin, input, injected);
  expect(failed.outcome).toBe('failed');
  expect(failed.trace).toEqual(['start', 'previous-findings', 'changed-code-verifier']);
  expect(failed.graph.prevented).toEqual(['finish']);
  expect(failed.verifications).toEqual([]);
  expect(injected.specialist.mock.calls.map(([request]) => request)).toEqual(
    specialistCalls(expectedSpecialists),
  );
  expect(injected.verify.mock.calls.map(([request]) => request)).toEqual(
    verificationCalls(expectedFindings),
  );

  injected.specialist.mockClear();
  injected.verify.mockClear();
  injected.specialist.mockImplementation(async (request) => ({
    ...request,
    status: 'completed' as const,
  }));
  injected.verify.mockImplementation(async (request) => ({
    ...request,
    status: request.findingId === 'second-open' ? 'closed' : 'open',
  }));

  const recovered = await runIncrementalWorkflowSmoke(document, pin, input, injected);
  expect(recovered.outcome).toBe('completed');
  expect(recovered.trace).toEqual([
    'start',
    'previous-findings',
    'changed-code-verifier',
    'finish',
  ]);
  expect(recovered.graph.completed).toEqual([
    'changed-code-verifier',
    'finish',
    'previous-findings',
    'start',
  ]);
  expect(recovered.verifications).toEqual([
    { findingId: 'first-open', headSha, status: 'open' },
    { findingId: 'second-open', headSha, status: 'closed' },
    { findingId: 'third-open', headSha, status: 'open' },
  ]);
  expect(injected.specialist.mock.calls.map(([request]) => request)).toEqual(
    specialistCalls(specialistIds),
  );
  expect(injected.verify.mock.calls.map(([request]) => request)).toEqual(
    verificationCalls(findingIds),
  );
}

describe('incremental partial verification failures', () => {
  it.each([0, 1, 2])(
    'fails at specialist position %i after its valid prefix, then reruns cleanly',
    async (position) => {
      const injected = handlers();
      failSpecialistAt(injected, position, position);
      await expectFailedAndCleanRerun(injected, specialistIds.slice(0, position + 1), []);
    },
  );

  it.each([0, 1, 2])(
    'fails at verifier position %i after its valid prefix, then reruns cleanly',
    async (position) => {
      const injected = handlers();
      failVerifierAt(injected, position, position);
      await expectFailedAndCleanRerun(injected, specialistIds, findingIds.slice(0, position + 1));
    },
  );

  it('verifies open findings without dispatching when no specialist scope overlaps', async () => {
    const injected = handlers();
    const noOverlap = {
      ...input,
      agents: [{ id: 'unrelated-specialist', paths: ['elsewhere.ts'] }],
    };

    const result = await runIncrementalWorkflowSmoke(document, pin, noOverlap, injected);

    expect(result.outcome).toBe('completed');
    expect(result.plan?.agents).toEqual([]);
    expect(injected.specialist).not.toHaveBeenCalled();
    expect(injected.verify.mock.calls.map(([request]) => request)).toEqual(
      verificationCalls(findingIds),
    );
    expect(
      result.verifications.map(({ findingId, headSha: verifiedHead }) => ({
        findingId,
        headSha: verifiedHead,
      })),
    ).toEqual(verificationCalls(findingIds));
  });
});
