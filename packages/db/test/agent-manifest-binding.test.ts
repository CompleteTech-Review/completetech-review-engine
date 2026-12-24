import { describe, expect, it, vi } from 'vitest';
import { bindAgentManifestToRun } from '../src/agent-manifest-binding.js';
import type { AgentManifestLoader } from '../src/agent-manifest-binding.js';
import type { TenantQueries } from '../src/tenant-database.js';

const input = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  runId: '22222222-2222-2222-2222-222222222222',
  stage: 'review',
  key: 'agent-one',
  version: '1.0.0',
};
const record = {
  id: '33333333-3333-3333-3333-333333333333',
  key: 'agent-one',
  version: '1.0.0',
  checksum: 'a'.repeat(64),
};

describe('trusted manifest binding', () => {
  it('rejects invalid inputs before any database call', async () => {
    const query = vi.fn();
    const load = vi.fn();
    await expect(
      bindAgentManifestToRun({ query } as TenantQueries, { load }, { ...input, stage: 'BAD' }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(query).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });
  it('rejects absent manifests and detects changed identities or digests', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: input.runId }] })
      .mockResolvedValueOnce({ rows: [{ id: input.runId }] });
    await expect(
      bindAgentManifestToRun(
        { query } as TenantQueries,
        { load: vi.fn().mockResolvedValue(undefined) },
        input,
      ),
    ).rejects.toMatchObject({ reason: 'not_found' });
    expect(query).not.toHaveBeenCalled();
    const load = vi
      .fn()
      .mockResolvedValueOnce(record)
      .mockResolvedValueOnce({ ...record, checksum: 'b'.repeat(64) });
    await expect(
      bindAgentManifestToRun({ query } as TenantQueries, { load } as AgentManifestLoader, input),
    ).rejects.toMatchObject({ reason: 'binding_mismatch' });
  });
});
