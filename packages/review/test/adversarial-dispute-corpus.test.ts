import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  runAdversarialWorkflowSmoke,
  type SmokeHandlers,
} from '../src/adversarial-workflow-smoke.js';

type CorpusCase = {
  id: string;
  fixture: { headSha: string; change: string };
  responses: {
    primary: unknown;
    challenger: unknown;
    verifier: unknown;
  };
  expected: Record<string, unknown>;
};

const document = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-adversarial-v1.json', import.meta.url),
    'utf8',
  ),
);
const digest = '98910e38354042ff93dab00ca06aad02e99a58cba944490a97ae505850a7d4c7';
const cases = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/adversarial-disputes-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as CorpusCase[];
const requiredIds = [
  'low-severity-dispute',
  'high-severity-missing-verifier',
  'blocker-absent-evidence',
  'blocker-same-vendor-verifier',
  'blocker-independent-reproduced-veto',
  'clean-control',
] as const;

function validateCorpus(entries: CorpusCase[]) {
  const ids = entries.map(({ id }) => id);
  if (new Set(ids).size !== ids.length || requiredIds.some((id) => !ids.includes(id))) {
    throw new Error('Missing or duplicate adversarial corpus case');
  }
}

function handlers(entry: CorpusCase): SmokeHandlers {
  return {
    primary: async () => structuredClone(entry.responses.primary) as never,
    challenger: async () => structuredClone(entry.responses.challenger) as never,
    arbiter: async () =>
      entry.responses.verifier === null
        ? undefined
        : (structuredClone(entry.responses.verifier) as never),
  };
}

async function replay(entry: CorpusCase) {
  return runAdversarialWorkflowSmoke(
    {
      document,
      pin: { key: 'fixture-adversarial', version: 1, contentDigest: digest },
      fixture: entry.fixture,
    },
    handlers(entry),
  );
}

describe('adversarial disputes synthetic corpus v1', () => {
  it('runs each independently labeled dispute through the pinned graph', async () => {
    validateCorpus(cases);
    expect(cases.map(({ id }) => id)).toEqual(requiredIds);

    for (const entry of cases) {
      const result = await replay(entry);
      expect(
        result.trace.map(({ nodeId }) => nodeId),
        entry.id,
      ).toEqual(['start', 'primary', 'challenger', 'arbiter', 'end']);
      expect(
        result.trace.every(({ status }) => status === 'succeeded'),
        entry.id,
      ).toBe(true);
      expect(result.status, entry.id).toBe('complete');
      if (result.status !== 'complete') throw new Error(`Incomplete replay: ${entry.id}`);
      expect(result.primary.agentId, entry.id).toBe(
        (entry.responses.primary as { agentId: string }).agentId,
      );
      expect(result.challenger.agentId, entry.id).toBe(
        (entry.responses.challenger as { agentId: string }).agentId,
      );
      expect(result.outcome, entry.id).toMatchObject(entry.expected);
      if (entry.expected.outcome === 'no_finding') {
        expect(result.primary.finding, entry.id).toBeNull();
        expect(result.challenger.findingId, entry.id).toBeNull();
      } else {
        expect(result.challenger.findingId, entry.id).toBe(entry.expected.findingId);
      }
    }
  });

  it('replays deterministically when cases run in a different order', async () => {
    const forward = new Map<string, unknown>();
    for (const entry of cases) forward.set(entry.id, (await replay(entry)).outcome);
    const reverse = new Map<string, unknown>();
    for (const entry of [...cases].reverse()) reverse.set(entry.id, (await replay(entry)).outcome);
    expect([...reverse.entries()].reverse()).toEqual([...forward.entries()]);
  });

  it('rejects duplicate IDs and head or finding binding mismatches', async () => {
    const duplicate = [...cases, structuredClone(cases[0]!)];
    expect(() => validateCorpus(duplicate)).toThrow('Missing or duplicate adversarial corpus case');
    expect(() => validateCorpus(cases.slice(1))).toThrow(
      'Missing or duplicate adversarial corpus case',
    );

    const wrongHead = structuredClone(cases[0]!);
    (wrongHead.responses.primary as { finding: { headSha: string } }).finding.headSha = '0'.repeat(
      40,
    );
    await expect(replay(wrongHead)).resolves.toMatchObject({
      status: 'incomplete',
      failedNode: 'primary',
    });

    const wrongFinding = structuredClone(cases[0]!);
    (wrongFinding.responses.challenger as { findingId: string }).findingId = 'other-finding';
    await expect(replay(wrongFinding)).resolves.toMatchObject({
      status: 'incomplete',
      failedNode: 'challenger',
    });
  });
});
