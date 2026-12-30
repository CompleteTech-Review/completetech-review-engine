import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createSnapshotRetrieval } from '../src/snapshot-retrieval.js';
import {
  runAdversarialWorkflowSmoke,
  type SmokeHandlers,
} from '../src/adversarial-workflow-smoke.js';

const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-adversarial-v1.json', import.meta.url),
  ).toString(),
);
const pin = {
  key: 'fixture-adversarial',
  version: 1,
  contentDigest: '98910e38354042ff93dab00ca06aad02e99a58cba944490a97ae505850a7d4c7',
};
const headSha = 'a'.repeat(40);
const fixture = { headSha, change: 'synthetic rounding change' };
const finding = {
  id: 'rounding',
  headSha,
  agentId: 'primary-agent',
  severity: 'blocker',
  evidenceLevel: 'test_reproduced',
  status: 'open',
} as const;
const primary = { agentId: 'primary-agent', vendor: 'primary-vendor', finding };
const trace = ['start', 'primary', 'challenger', 'arbiter', 'end'];
const companionPath = 'tests/rounding.spec.ts';
const changedFile = { path: 'src/rounding.ts', content: 'return total / count;' };

function makeHandlers(retrieval: {
  list: () => readonly string[];
  read: (path: string) => string | undefined;
}) {
  const observedPaths: string[] = [];
  const arbiter = vi.fn(async () => undefined);
  const handlers: SmokeHandlers = {
    primary: vi.fn(async () => primary),
    challenger: vi.fn(async () => {
      observedPaths.push(companionPath);
      try {
        const evidence = retrieval.read(companionPath);
        return {
          agentId: 'challenger-agent',
          findingId: finding.id,
          vote: evidence?.includes('rounds to the nearest integer')
            ? ('disagree' as const)
            : ('abstain' as const),
        };
      } catch {
        return { agentId: 'challenger-agent', findingId: finding.id, vote: 'abstain' as const };
      }
    }),
    arbiter,
  };
  return { handlers, observedPaths, arbiter };
}

describe('challenger snapshot counterevidence', () => {
  it('uses admitted companion evidence, attributes the finding, and passes the vote to arbitration', async () => {
    const retrieval = createSnapshotRetrieval([
      changedFile,
      { path: companionPath, content: 'The expected result rounds to the nearest integer.' },
    ]);
    const { handlers, observedPaths, arbiter } = makeHandlers(retrieval);
    const result = await runAdversarialWorkflowSmoke({ document, pin, fixture }, handlers);

    expect(retrieval.list()).toEqual(['src/rounding.ts', companionPath]);
    expect(observedPaths).toEqual([companionPath]);
    expect(result).toMatchObject({
      status: 'complete',
      primary,
      challenger: { agentId: 'challenger-agent', findingId: finding.id, vote: 'disagree' },
      outcome: {
        outcome: 'human_review',
        reason: 'verifier_evidence_missing',
        dissentingAgentIds: ['challenger-agent'],
      },
    });
    expect(result.trace.map((entry) => entry.nodeId)).toEqual(trace);
    expect(arbiter).toHaveBeenCalledExactlyOnceWith(
      fixture,
      primary,
      expect.objectContaining({
        agentId: 'challenger-agent',
        findingId: finding.id,
        vote: 'disagree',
      }),
    );
  });

  it('pairs a missing companion with the same changed file and records abstention, not refutation', async () => {
    const retrieval = createSnapshotRetrieval([changedFile]);
    const { handlers, observedPaths, arbiter } = makeHandlers(retrieval);
    const result = await runAdversarialWorkflowSmoke({ document, pin, fixture }, handlers);

    expect(retrieval.list()).toEqual(['src/rounding.ts']);
    expect(observedPaths).toEqual([companionPath]);
    expect(result).toMatchObject({
      status: 'complete',
      primary,
      challenger: { findingId: finding.id, vote: 'abstain' },
      outcome: { outcome: 'not_disputed', reason: 'no_dissent', dissentingAgentIds: [] },
    });
    expect(result.trace.map((entry) => entry.nodeId)).toEqual(trace);
    expect(arbiter).toHaveBeenCalledExactlyOnceWith(
      fixture,
      primary,
      expect.objectContaining({ findingId: finding.id, vote: 'abstain' }),
    );
  });

  it('records a failed exact-path read as abstention and passes that status to arbitration', async () => {
    const base = createSnapshotRetrieval([
      changedFile,
      { path: companionPath, content: 'The expected result rounds to the nearest integer.' },
    ]);
    const read = vi.fn((path: string) => {
      if (path === companionPath) throw new Error('synthetic retrieval failure');
      return base.read(path);
    });
    const retrieval = { list: base.list, read };
    const { handlers, observedPaths, arbiter } = makeHandlers(retrieval);
    const result = await runAdversarialWorkflowSmoke({ document, pin, fixture }, handlers);

    expect(observedPaths).toEqual([companionPath]);
    expect(read).toHaveBeenCalledExactlyOnceWith(companionPath);
    expect(result).toMatchObject({
      status: 'complete',
      primary,
      challenger: { findingId: finding.id, vote: 'abstain' },
      outcome: { outcome: 'not_disputed', reason: 'no_dissent', dissentingAgentIds: [] },
    });
    expect(result.trace.map((entry) => entry.nodeId)).toEqual(trace);
    expect(arbiter).toHaveBeenCalledExactlyOnceWith(
      fixture,
      primary,
      expect.objectContaining({ findingId: finding.id, vote: 'abstain' }),
    );
  });
});
