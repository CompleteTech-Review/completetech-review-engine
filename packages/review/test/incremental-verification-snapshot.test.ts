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
    { id: 'old-path-agent', paths: ['old.ts'] },
    { id: 'new-path-agent', paths: ['new.ts'] },
    { id: 'unrelated-agent', paths: ['elsewhere.ts'] },
  ],
  findings: [
    { id: 'outside-open-finding', status: 'open' as const },
    { id: 'second-open-finding', status: 'open' as const },
  ],
};
type VerificationResponse = {
  findingId: string;
  headSha: string;
  status: 'open' | 'closed';
};

const handlers = () => ({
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
});

describe('incremental verification snapshots', () => {
  it('records the single accepted status observation across rename paths', async () => {
    const injected = handlers();
    let statusReads = 0;
    injected.verify.mockImplementation(async (request) => {
      if (request.findingId === 'outside-open-finding') {
        return {
          ...request,
          get status(): 'open' | 'closed' {
            statusReads += 1;
            return statusReads === 1 ? 'open' : 'closed';
          },
        };
      }
      return { ...request, status: 'closed' };
    });

    const result = await runIncrementalWorkflowSmoke(document, pin, input, injected);

    expect(result.outcome).toBe('completed');
    expect(result.trace).toEqual(['start', 'previous-findings', 'changed-code-verifier', 'finish']);
    expect(result.plan?.agents).toEqual(['new-path-agent', 'old-path-agent']);
    expect(injected.specialist.mock.calls.map(([request]) => request.agentId)).toEqual([
      'new-path-agent',
      'old-path-agent',
    ]);
    expect(injected.verify.mock.calls.map(([request]) => request.findingId)).toEqual([
      'outside-open-finding',
      'second-open-finding',
    ]);
    expect(statusReads).toBe(1);
    expect(result.verifications).toEqual([
      { findingId: 'outside-open-finding', headSha, status: 'open' },
      { findingId: 'second-open-finding', headSha, status: 'closed' },
    ]);
  });

  it.each([
    ['a mismatched finding ID', 'findingId'],
    ['a stale head', 'headSha'],
  ] as const)(
    'rejects a later verification with %s without exposing partial results',
    async (_label, field) => {
      const injected = handlers();
      injected.verify.mockImplementation(async (request) => {
        if (request.findingId === 'second-open-finding') {
          return {
            ...request,
            [field]: field === 'findingId' ? 'unexpected-finding' : baseSha,
            status: 'closed' as const,
          };
        }
        return { ...request, status: 'open' as const };
      });

      const result = await runIncrementalWorkflowSmoke(document, pin, input, injected);

      expect(result.outcome).toBe('failed');
      expect(result.trace).toEqual(['start', 'previous-findings', 'changed-code-verifier']);
      expect(result.graph.prevented).toEqual(['finish']);
      expect(result.verifications).toEqual([]);
      expect(injected.verify).toHaveBeenCalledTimes(2);
    },
  );
});
