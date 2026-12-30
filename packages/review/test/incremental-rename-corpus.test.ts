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
const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/incremental-renames-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as {
  version: number;
  cases: {
    id: string;
    changes: { path: string; previousPath: string }[];
    agents: { id: string; paths: string[] }[];
    findings: { id: string; status: 'open' | 'closed' }[];
    expectedSpecialists: string[];
    expectedVerifications: string[];
  }[];
};
const pin = createHash('sha256')
  .update(JSON.stringify(WorkflowDocumentSchema.parse(document)))
  .digest('hex');
const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);

function handlers() {
  return {
    specialist: vi.fn(async (request: { agentId: string; headSha: string }) => ({
      ...request,
      status: 'completed' as const,
    })),
    verify: vi.fn(async (request: { findingId: string; headSha: string }) => ({
      ...request,
      status: 'open' as const,
    })),
  };
}

describe('pinned incremental preset rename corpus v1', () => {
  it('contains versioned multi-file rename cases', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.length).toBeGreaterThanOrEqual(3);
  });

  it.each(corpus.cases)(
    '$id selects specialists and verifies findings independently',
    async (testCase) => {
      const injected = handlers();
      const result = await runIncrementalWorkflowSmoke(
        document,
        pin,
        {
          baseSha,
          headSha,
          changes: testCase.changes,
          agents: testCase.agents,
          findings: testCase.findings,
        },
        injected,
      );

      expect(result.outcome).toBe('completed');
      expect(result.trace).toEqual([
        'start',
        'previous-findings',
        'changed-code-verifier',
        'finish',
      ]);
      expect(result.plan?.agents).toEqual(testCase.expectedSpecialists);
      expect(injected.specialist.mock.calls.map(([request]) => request.agentId)).toEqual(
        testCase.expectedSpecialists,
      );
      for (const agentId of testCase.expectedSpecialists) {
        expect(
          injected.specialist.mock.calls.filter(([request]) => request.agentId === agentId),
        ).toHaveLength(1);
      }
      expect(injected.specialist.mock.calls.every(([request]) => request.headSha === headSha)).toBe(
        true,
      );
      expect(injected.verify.mock.calls.map(([request]) => request.findingId)).toEqual(
        testCase.expectedVerifications,
      );
      expect(injected.verify.mock.calls.every(([request]) => request.headSha === headSha)).toBe(
        true,
      );
      expect(result.verifications.map(({ findingId }) => findingId)).toEqual(
        testCase.expectedVerifications,
      );
      expect(result.verifications.every((verification) => verification.headSha === headSha)).toBe(
        true,
      );
    },
  );

  it('rejects an invalid rename and prevents finish', async () => {
    const injected = handlers();
    const result = await runIncrementalWorkflowSmoke(
      document,
      pin,
      {
        baseSha,
        headSha,
        changes: [{ path: 'src/new.ts', previousPath: '../src/old.ts' }],
        agents: [{ id: 'owner', paths: ['src/old.ts', 'src/new.ts'] }],
        findings: [{ id: 'open-finding', status: 'open' }],
      },
      injected,
    );

    expect(result.outcome).toBe('failed');
    expect(result.trace).toEqual(['start', 'previous-findings']);
    expect(result.graph.prevented).toEqual(['changed-code-verifier', 'finish']);
    expect(injected.specialist).not.toHaveBeenCalled();
    expect(injected.verify).not.toHaveBeenCalled();
  });

  it.each(['specialist', 'verification'] as const)(
    'rejects a stale %s response and prevents finish',
    async (staleHandler) => {
      const injected = handlers();
      if (staleHandler === 'specialist') {
        injected.specialist.mockImplementationOnce(async (request) => ({
          ...request,
          headSha: baseSha,
          status: 'completed' as const,
        }));
      } else {
        injected.verify.mockImplementationOnce(async (request) => ({
          ...request,
          headSha: baseSha,
          status: 'open' as const,
        }));
      }
      const firstCase = corpus.cases[0]!;
      const result = await runIncrementalWorkflowSmoke(
        document,
        pin,
        {
          baseSha,
          headSha,
          changes: firstCase.changes,
          agents: firstCase.agents,
          findings: firstCase.findings,
        },
        injected,
      );

      expect(result.outcome).toBe('failed');
      expect(result.trace).toEqual(['start', 'previous-findings', 'changed-code-verifier']);
      expect(result.graph.prevented).toEqual(['finish']);
      expect(result.verifications).toEqual([]);
    },
  );
});
