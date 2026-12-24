import { describe, expect, it, vi } from 'vitest';
import { canonicalManifest } from '../src/agent-manifest-canonical.js';
import { createMockAgentBinding } from '../src/mock-agent-binding.js';
import type { AgentManifestLoader } from '../src/agent-manifest-binding.js';
import type { TenantQueries } from '../src/tenant-database.js';

const agent = {
  key: 'mock-reviewer',
  name: 'Mock Reviewer',
  version: '1.0.0',
  disciplines: ['correctness', 'security', 'tests'],
  appliesTo: ['**/*.ts', '**/*.tsx'],
  evidenceLevels: ['static_tool', 'model_inferred'],
  severityMap: { 'security/no-eval': 'blocker', 'tests/missing': 'medium' },
  budgetWeight: 1,
};
// Illustrative test provisioning only; production has no default manifest.
const document = {
  schemaVersion: 1,
  key: agent.key,
  name: agent.name,
  version: agent.version,
  scope: 'offline mock',
  disciplines: agent.disciplines,
  applicability: { paths: agent.appliesTo, languages: ['typescript'], changeSignals: [] },
  evidenceByTier: { '0': [], '1': [], '2': [] },
  rubricRef: { key: 'test-rubric', version: '1.0.0' },
  interviewRubricRef: null,
  severityMap: agent.severityMap,
  budgetWeight: 1,
  budget: { maxTurns: 1, maxInputTokens: 1, maxOutputTokens: 1, timeoutMs: 1 },
  fusion: { eligible: false, attribution: 'per-agent' },
  defaultPreset: { key: 'test-preset', version: '1.0.0' },
  workflowRef: { key: 'test-workflow', version: '1.0.0' },
  outputs: ['findings'],
};
const id = '33333333-3333-3333-3333-333333333333';
const runAgentId = '44444444-4444-4444-4444-444444444444';
const input = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  runId: '22222222-2222-2222-2222-222222222222',
  executedAgent: agent,
};
const row = {
  id,
  key: document.key,
  version: document.version,
  name: document.name,
  checksum: canonicalManifest(document).checksum,
  document,
};
const pin = { id, checksum: row.checksum };
const loader = (value: unknown) =>
  ({ load: vi.fn().mockResolvedValue(value) }) as unknown as AgentManifestLoader;

describe('opt-in offline mock binding', () => {
  it('rejects disabled, malformed, and unrelated pins', async () => {
    expect(() => createMockAgentBinding(loader(row), undefined as never)).toThrow();
    const query = vi.fn();
    for (const bad of [
      undefined,
      { ...row, id: input.runId },
      { ...row, checksum: 'f'.repeat(64) },
      {
        ...row,
        document: { ...document, applicability: { ...document.applicability, paths: ['**/*'] } },
      },
    ]) {
      const binding = createMockAgentBinding(loader(bad), pin);
      await expect(
        binding.verify({ query } as TenantQueries, {
          ...input,
          runAgentId,
          expectedStatus: 'completed',
        }),
      ).rejects.toMatchObject({ reason: 'binding_mismatch' });
    }
    expect(query).not.toHaveBeenCalled();
  });
  it('binds the pinned manifest and rejects a changed catalog across binding', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: input.runId }] })
      .mockResolvedValueOnce({ rows: [{ id: runAgentId }] });
    const registry = loader(row);
    const binding = createMockAgentBinding(registry, pin);
    await expect(binding.bind({ query } as TenantQueries, input)).resolves.toEqual({
      runAgentId,
      manifestId: id,
      manifestKey: 'mock-reviewer',
    });
    expect(registry.load).toHaveBeenCalledTimes(2);
    const changing = {
      load: vi
        .fn()
        .mockResolvedValueOnce(row)
        .mockResolvedValueOnce({ ...row, id: input.runId }),
    } as unknown as AgentManifestLoader;
    const again = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: input.runId }] })
      .mockResolvedValueOnce({ rows: [{ id: runAgentId }] });
    await expect(
      createMockAgentBinding(changing, pin).bind({ query: again } as TenantQueries, input),
    ).rejects.toMatchObject({ reason: 'binding_mismatch' });
  });
  it('rejects a valid pinned document whose legacy projection differs', async () => {
    const other = {
      ...document,
      severityMap: { ...document.severityMap, 'tests/missing': 'high' },
    };
    const checksum = canonicalManifest(other).checksum;
    const registry = loader({ ...row, document: other, checksum });
    const query = vi.fn();
    await expect(
      createMockAgentBinding(registry, { id, checksum }).bind({ query } as TenantQueries, input),
    ).rejects.toMatchObject({ reason: 'binding_mismatch' });
    expect(query).not.toHaveBeenCalled();
  });
  it('rejects a changed executed definition before catalog or database access', async () => {
    const registry = loader(row);
    const query = vi.fn();
    const binding = createMockAgentBinding(registry, pin);
    await expect(
      binding.bind({ query } as TenantQueries, {
        ...input,
        executedAgent: { ...agent, evidenceLevels: ['static_tool'] },
      }),
    ).rejects.toMatchObject({ reason: 'binding_mismatch' });
    expect(registry.load).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });
  it('verifies the exact retained tuple and terminal status without inserting', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: runAgentId }] });
    const binding = createMockAgentBinding(loader(row), pin);
    await expect(
      binding.verify({ query } as TenantQueries, {
        ...input,
        runAgentId,
        expectedStatus: 'failed',
      }),
    ).resolves.toEqual({ runAgentId, manifestId: id, manifestKey: 'mock-reviewer' });
    expect(query.mock.calls[0]![1]).toEqual([
      input.tenantId,
      input.runId,
      runAgentId,
      id,
      'failed',
    ]);
    expect(query.mock.calls[0]![0]).not.toMatch(/\bINSERT\b/i);
    query.mockResolvedValue({ rows: [] });
    await expect(
      binding.verify({ query } as TenantQueries, {
        ...input,
        runAgentId,
        expectedStatus: 'completed',
      }),
    ).rejects.toMatchObject({ reason: 'binding_mismatch' });
  });
});
