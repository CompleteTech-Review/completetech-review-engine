import { describe, expect, it, vi } from 'vitest';
import { readBaseBranchRules, type RulesetsTransport } from '../src/base-branch-rules.js';

const binding = { repositoryId: 42, baseBranch: 'release/v1' };
const status = (id: number, checks: unknown) => ({
  type: 'required_status_checks',
  ruleset_id: id,
  ruleset_source_type: 'Repository',
  ruleset_source: 'example/repo',
  parameters: { required_status_checks: checks },
});
const envelope = (rules: unknown[]) => ({ ...binding, permission: 'read', complete: true, rules });
const transport = (response: unknown): RulesetsTransport => ({
  read: vi.fn().mockResolvedValue(response),
});

describe('base branch rules reader', () => {
  it('binds the exact slash-containing branch and retains every source requirement', async () => {
    const client = transport(
      envelope([
        status(1, [
          { context: 'CI', integration_id: 10 },
          { context: 'CI', integration_id: 11 },
        ]),
        status(2, [{ context: 'CI' }, { context: 'deploy', integration_id: null }]),
        { type: 'deletion' },
      ]),
    );
    const result = await readBaseBranchRules(binding, client);
    expect(client.read).toHaveBeenCalledWith(binding);
    expect(result).toEqual({
      ...binding,
      requirements: [
        {
          context: 'CI',
          integrationId: 10,
          rulesetId: 1,
          rulesetSourceType: 'Repository',
          rulesetSource: 'example/repo',
        },
        {
          context: 'CI',
          integrationId: 11,
          rulesetId: 1,
          rulesetSourceType: 'Repository',
          rulesetSource: 'example/repo',
        },
        {
          context: 'CI',
          integrationId: null,
          rulesetId: 2,
          rulesetSourceType: 'Repository',
          rulesetSource: 'example/repo',
        },
        {
          context: 'deploy',
          integrationId: null,
          rulesetId: 2,
          rulesetSourceType: 'Repository',
          rulesetSource: 'example/repo',
        },
      ],
    });
  });
  it('accepts a proven complete empty result', async () => {
    expect((await readBaseBranchRules(binding, transport(envelope([])))).requirements).toEqual([]);
  });
  it.each([
    { ...envelope([]), repositoryId: 43 },
    { ...envelope([]), baseBranch: 'release' },
    { ...envelope([]), permission: 'none' },
    { ...envelope([]), complete: false },
    { ...envelope([]), complete: undefined },
    { ...envelope([]), rules: null },
    envelope([status(1, null)]),
    envelope([status(1, [{}])]),
    envelope([status(1, [{ context: '' }])]),
    envelope([status(1, [{ context: 'CI', integration_id: -1 }])]),
    envelope([status(0, [{ context: 'CI' }])]),
    envelope([{ type: 'required_status_checks', parameters: {} }]),
    envelope([{}]),
  ])('rejects unavailable, mismatched or malformed responses', async (response) => {
    await expect(readBaseBranchRules(binding, transport(response))).rejects.toThrow();
  });
  it('rejects invalid bindings before calling transport', async () => {
    const client = transport(envelope([]));
    await expect(readBaseBranchRules({ ...binding, repositoryId: 0 }, client)).rejects.toThrow();
    await expect(readBaseBranchRules({ ...binding, baseBranch: '' }, client)).rejects.toThrow();
    expect(client.read).not.toHaveBeenCalled();
  });
  it('does not turn transport failures into empty requirements', async () => {
    await expect(
      readBaseBranchRules(binding, { read: vi.fn().mockRejectedValue(new Error('denied')) }),
    ).rejects.toThrow();
  });
});
