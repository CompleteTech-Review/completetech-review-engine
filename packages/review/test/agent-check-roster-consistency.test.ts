import { describe, expect, it } from 'vitest';
import { planAgentCheckResume } from '../src/agent-check-resume-plan.js';
import {
  createPerAgentChecks,
  type PerAgentCheckCreateRequest,
  type PerAgentCheckOptions,
} from '../src/per-agent-check.js';

const headSha = 'a'.repeat(40);
const base = {
  enabled: true,
  runId: 'run-1',
  headSha,
  dashboardOrigin: 'https://app.example.test',
  specialists: [
    { agentId: 'first', status: 'completed' as const },
    { agentId: 'second', status: 'completed' as const },
    { agentId: 'skipped', status: 'skipped' as const },
  ],
};

function writer(onCreate: (request: PerAgentCheckCreateRequest) => Promise<void> = async () => {}) {
  const calls: PerAgentCheckCreateRequest[] = [];
  return {
    calls,
    writer: {
      async create(request: PerAgentCheckCreateRequest) {
        calls.push(request);
        await onCreate(request);
        return {
          id: calls.length,
          name: request.name,
          headSha: request.head_sha,
          externalId: request.external_id,
          status: 'queued' as const,
          conclusion: null,
          detailsUrl: request.details_url,
        };
      },
    },
  };
}

describe('agent check roster snapshot', () => {
  it('reads changing option and specialist getters once for creation', async () => {
    let reads = 0;
    let idReads = 0;
    let statusReads = 0;
    const options = {
      get enabled() {
        reads += 1;
        return reads === 1;
      },
      get runId() {
        reads += 1;
        return 'run-1';
      },
      get headSha() {
        reads += 1;
        return headSha;
      },
      get dashboardOrigin() {
        reads += 1;
        return 'https://app.example.test';
      },
      get specialists() {
        reads += 1;
        return [
          {
            get agentId() {
              idReads += 1;
              return 'first';
            },
            get status() {
              statusReads += 1;
              return statusReads === 1 ? ('completed' as const) : ('skipped' as const);
            },
          },
        ];
      },
    };
    const f = writer();
    await createPerAgentChecks(f.writer, options).create();
    expect(reads).toBe(5);
    expect(idReads).toBe(1);
    expect(statusReads).toBe(1);
    expect(f.calls.map((call) => call.external_id)).toEqual(['run:run-1:agent:first']);
  });

  it('uses indexed entries even when an iterator omits a completed specialist', async () => {
    const specialists = [...base.specialists];
    Object.defineProperty(specialists, Symbol.iterator, {
      value: function* () {
        yield specialists[1]!;
        yield specialists[2]!;
      },
    });
    const f = writer();
    await createPerAgentChecks(f.writer, { ...base, specialists }).create();
    expect(f.calls.map((call) => call.external_id)).toEqual([
      'run:run-1:agent:first',
      'run:run-1:agent:second',
    ]);
  });

  it('rejects duplicate and sparse indexed rosters before any writes', () => {
    const f = writer();
    const duplicate = [
      { agentId: 'same', status: 'completed' as const },
      { agentId: 'same', status: 'skipped' as const },
    ];
    const sparse = new Array<(typeof base.specialists)[number]>(1);
    for (const specialists of [duplicate, sparse]) {
      expect(() => createPerAgentChecks(f.writer, { ...base, specialists })).toThrow();
    }
    expect(f.calls).toEqual([]);
  });

  it('keeps later requests on the initial roster while the first create is pending', async () => {
    let release!: () => void;
    let first = true;
    const f = writer(() => {
      if (!first) return Promise.resolve();
      first = false;
      return new Promise<void>((resolve) => (release = resolve));
    });
    const mutable: {
      enabled: boolean;
      runId: string;
      headSha: string;
      dashboardOrigin: string;
      specialists: { agentId: string; status: 'completed' | 'skipped' }[];
    } = { ...base, specialists: [...base.specialists] };
    const creation = createPerAgentChecks(f.writer, mutable satisfies PerAgentCheckOptions);
    const pending = creation.create();
    mutable.enabled = false;
    mutable.runId = 'changed';
    mutable.headSha = 'b'.repeat(40);
    mutable.dashboardOrigin = 'https://changed.example.test';
    mutable.specialists[1] = { agentId: 'replacement', status: 'completed' };
    release();
    await pending;
    expect(
      f.calls.map(({ external_id, head_sha, details_url }) => [external_id, head_sha, details_url]),
    ).toEqual([
      ['run:run-1:agent:first', headSha, 'https://app.example.test/dashboard/runs/run-1'],
      ['run:run-1:agent:second', headSha, 'https://app.example.test/dashboard/runs/run-1'],
    ]);
  });

  it('keeps skipped specialists ineligible and does not replan confirmed specialists', () => {
    const check = {
      id: 41,
      name: 'CompleteTech Review / first',
      headSha,
      externalId: 'run:run-1:agent:first',
      status: 'queued' as const,
      conclusion: null,
      detailsUrl: 'https://app.example.test/dashboard/runs/run-1',
    };
    const plan = planAgentCheckResume({
      ...base,
      inventoryComplete: true,
      priorConfirmations: [{ agentId: 'first', check }],
      inventory: [check],
    });
    expect(plan.confirmedAgentIds).toEqual(['first']);
    expect(plan.remainingSpecialists).toEqual([{ agentId: 'second', status: 'completed' }]);
    expect(plan.remainingSpecialists.some(({ agentId }) => agentId === 'skipped')).toBe(false);
  });
});
