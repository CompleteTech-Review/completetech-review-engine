import { describe, expect, it, vi } from 'vitest';
import { createModelPoolStore, type PoolMember } from '../src/model-pool-store.js';
import type { TenantDatabase } from '../src/tenant-database.js';

const tenant = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const member = { modelId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', modelVersion: 1 };
const definition = (members: PoolMember[]) => ({ id: tenant, version: 1, members });

function setup() {
  const transaction = vi.fn().mockRejectedValue(new Error('instrumented database'));
  const db: TenantDatabase = { transaction, close: async () => {} };
  return { store: createModelPoolStore(db), transaction };
}

const middleHole = [member, member, { ...member, modelVersion: 2 }];
delete middleHole[1];

describe('pool member array validation', () => {
  it('allows a dense definition to reach the database', async () => {
    const { store, transaction } = setup();
    await expect(store.registerPool(tenant, definition([member]))).rejects.toMatchObject({
      reason: 'unavailable',
    });
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['one missing member', new Array<PoolMember>(1)],
    ['a missing middle member', middleHole],
  ])('rejects %s before database work', async (_description, members) => {
    const { store, transaction } = setup();
    await expect(
      store.registerPool(tenant, definition(members as PoolMember[])),
    ).rejects.toMatchObject({
      reason: 'invalid_input',
    });
    expect(transaction).not.toHaveBeenCalled();
  });
});
