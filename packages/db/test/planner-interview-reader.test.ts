import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { readPlannerInterview } from '../src/planner-interview-reader.js';
import type { TenantDatabase, TenantQueries } from '../src/tenant-database.js';

const input = () => ({
  tenantId: randomUUID(),
  repositoryId: randomUUID(),
  sessionId: randomUUID(),
});

function mockDatabase(row: unknown) {
  const query = vi.fn().mockResolvedValue({ rows: row === null ? [] : [row] });
  const transaction = vi.fn(
    async (_tenant: string, operation: (tx: TenantQueries) => Promise<unknown>) =>
      operation({ query } as unknown as TenantQueries),
  );
  return { database: { transaction } as unknown as TenantDatabase, transaction, query };
}

describe('planner interview reader', () => {
  it('binds the exact authorized scope in one tenant transaction and returns sealed history', async () => {
    const scope = input();
    const result = {
      engagements: [{ specialist_id: 'security', reason: 'Threat model' }],
      rounds: [
        {
          round_number: 1,
          questions: [
            {
              question_number: 4,
              position: 1,
              specialist_id: 'security',
              prompt: 'Where is data stored?',
              options: [{ option_key: 'A', option_text: 'In region' }],
              answers: [{ option_key: 'A', observation_id: 'observation-1', fence_id: '9' }],
            },
          ],
        },
      ],
      overflow: false,
    };
    const { database, transaction, query } = mockDatabase(result);
    expect(await readPlannerInterview(database, scope)).toEqual({
      status: 'complete',
      engagements: result.engagements,
      rounds: result.rounds,
    });
    expect(transaction).toHaveBeenCalledWith(scope.tenantId, expect.any(Function));
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[1]).toEqual([scope.tenantId, scope.repositoryId, scope.sessionId]);
  });

  it('returns an explicit incomplete result when bounded history overflows', async () => {
    const { database } = mockDatabase({ overflow: true, engagements: [], rounds: [] });
    expect(await readPlannerInterview(database, input())).toEqual({
      status: 'incomplete',
      reason: 'result_limit_exceeded',
    });
  });

  it('returns an empty complete history for an authorized session without an interview', async () => {
    const { database } = mockDatabase({ engagements: [], rounds: [], overflow: false });
    expect(await readPlannerInterview(database, input())).toEqual({
      status: 'complete',
      engagements: [],
      rounds: [],
    });
  });

  it('propagates database failures', async () => {
    const database = {
      transaction: vi.fn().mockRejectedValue(new Error('unavailable')),
    } as unknown as TenantDatabase;
    await expect(readPlannerInterview(database, input())).rejects.toThrow('unavailable');
  });
});
