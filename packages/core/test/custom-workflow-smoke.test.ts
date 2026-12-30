import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runCustomWorkflowSmoke } from '../src/custom-workflow-smoke.js';

const bytes = readFileSync(
  new URL('../../../docs/examples/workflow-custom-v1.json', import.meta.url),
);
const digest = (input: Uint8Array) => createHash('sha256').update(input).digest('hex');
const identity = { key: 'fixture-custom', version: 1, contentDigest: digest(bytes) };
const approval = { tenant: 'tenant-a', ...identity };
const success = (nodeId: string) => ({ nodeId, status: 'succeeded' as const });
const ledger = { ...identity, records: [success('start'), success('fork'), success('alpha')] };
const input = () => ({ tenant: 'tenant-a', approval, identity, documentBytes: bytes });
const requiredSpecialists = [
  { agent: 'alpha', manifestVersion: '1.2.3' },
  { agent: 'beta', manifestVersion: '2.3.4' },
];
const specialistGraphBytes = (nodes = ['alpha', 'beta']) => {
  const graph = JSON.parse(bytes.toString());
  graph.nodes = graph.nodes.map((node: { id: string; [key: string]: unknown }) => {
    if (!nodes.includes(node.id)) return node;
    return {
      id: node.id,
      type: 'specialist_agent',
      dependsOn: ['fork'],
      config: {
        agent: node.id,
        manifestVersion: node.id === 'alpha' ? '1.2.3' : '2.3.4',
        timeoutMs: 30_000,
        maxCostMicrousd: 1_000,
      },
    };
  });
  return Buffer.from(JSON.stringify(graph));
};
const pinnedInput = (documentBytes: Uint8Array) => {
  const pin = { ...identity, contentDigest: digest(documentBytes) };
  return { ...input(), documentBytes, identity: pin, approval: { tenant: 'tenant-a', ...pin } };
};

describe('custom workflow smoke', () => {
  it.each(['clean', 'changed'])(
    'executes the example with synthetic %s fixture and actual trace',
    async (fixture) => {
      const handler = vi.fn(async (node: { id: string }, value: string) => {
        expect(value).toBe(fixture);
        return node.id === 'beta' && value === 'changed'
          ? ('failed' as const)
          : ('succeeded' as const);
      });
      const result = await runCustomWorkflowSmoke({ ...input(), fixture, handler });
      expect(handler.mock.calls.map(([node]) => node.id)).toEqual(
        fixture === 'clean'
          ? ['start', 'fork', 'alpha', 'beta', 'join', 'finish']
          : ['start', 'fork', 'alpha', 'beta'],
      );
      expect(result.outcome).toBe(fixture === 'clean' ? 'succeeded' : 'failed');
      expect(result.replay.prevented).toEqual(fixture === 'clean' ? [] : ['finish', 'join']);
      expect(result.ledger.records.at(-1)).toEqual({
        nodeId: fixture === 'clean' ? 'finish' : 'beta',
        status: fixture === 'clean' ? 'succeeded' : 'failed',
      });
    },
  );

  it('accepts identity metadata without adding it to the default ledger', async () => {
    const extendedIdentity = { ...identity, versionId: 'revision-1' };
    const result = await runCustomWorkflowSmoke({
      ...input(),
      identity: extendedIdentity,
      fixture: 'clean',
      handler: async () => 'succeeded' as const,
    });
    expect(result.outcome).toBe('succeeded');
    expect(result.ledger).not.toHaveProperty('versionId');
  });

  it('keeps the original identity pin when the caller mutates it during execution', async () => {
    const mutableIdentity = { ...identity };
    const result = await runCustomWorkflowSmoke({
      ...input(),
      identity: mutableIdentity,
      fixture: 'clean',
      handler: async () => {
        mutableIdentity.contentDigest = 'a'.repeat(64);
        return 'succeeded' as const;
      },
    });
    expect(result.outcome).toBe('succeeded');
    expect(result.ledger.contentDigest).toBe(identity.contentDigest);
  });

  it('resumes a valid partial ledger without rerunning completed nodes', async () => {
    const handler = vi.fn(async (_node: { id: string }) => 'succeeded' as const);
    const result = await runCustomWorkflowSmoke({ ...input(), ledger, fixture: 'clean', handler });
    expect(handler.mock.calls.map(([node]) => node.id)).toEqual(['beta', 'join', 'finish']);
    expect(result.outcome).toBe('succeeded');
    expect(ledger.records).toHaveLength(3);
  });

  it('checks required identities and manifest versions on the digest-pinned graph before dispatch', async () => {
    const documentBytes = specialistGraphBytes();
    const pin = pinnedInput(documentBytes);
    const handler = vi.fn(async (_node: { id: string }) => 'succeeded' as const);
    const result = await runCustomWorkflowSmoke({
      ...pin,
      requiredSpecialists,
      fixture: 'clean',
      handler,
    });
    expect(result.outcome).toBe('succeeded');
    expect(handler.mock.calls.map(([node]) => node.id)).toContain('alpha');
    expect(handler.mock.calls.map(([node]) => node.id)).toContain('beta');

    handler.mockClear();
    const missing = pinnedInput(specialistGraphBytes(['alpha']));
    await expect(
      runCustomWorkflowSmoke({ ...missing, requiredSpecialists, fixture: 'clean', handler }),
    ).rejects.toThrow('Required specialist pin is missing or conflicting: beta');
    expect(handler).not.toHaveBeenCalled();

    const wrongVersionBytes = specialistGraphBytes().toString().replace('2.3.4', '2.3.5');
    const wrongVersion = pinnedInput(Buffer.from(wrongVersionBytes));
    await expect(
      runCustomWorkflowSmoke({
        ...wrongVersion,
        requiredSpecialists,
        fixture: 'clean',
        handler,
      }),
    ).rejects.toThrow('Required specialist pin is missing or conflicting: beta');
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects invalid sets and stale ledgers before dispatch, and preserves valid partial replay', async () => {
    const documentBytes = specialistGraphBytes();
    const pin = pinnedInput(documentBytes);
    const handler = vi.fn(async (_node: { id: string }) => 'succeeded' as const);
    for (const required of [
      [],
      [
        { agent: 'alpha', manifestVersion: '1.2.3' },
        { agent: 'alpha', manifestVersion: '1.2.3' },
      ],
      [{ agent: 'Bad Agent', manifestVersion: '1.2.3' }],
      [{ agent: 'alpha', manifestVersion: 'latest' }],
    ]) {
      await expect(
        runCustomWorkflowSmoke({
          ...pin,
          requiredSpecialists: required,
          fixture: 'clean',
          handler,
        }),
      ).rejects.toThrow();
    }
    await expect(
      runCustomWorkflowSmoke({
        ...pin,
        requiredSpecialists,
        ledger: { ...identity, records: [success('fork')] },
        fixture: 'clean',
        handler,
      }),
    ).rejects.toThrow();
    expect(handler).not.toHaveBeenCalled();

    const partialLedger = {
      ...pin.identity,
      records: [success('start'), success('fork'), success('alpha')],
    };
    const result = await runCustomWorkflowSmoke({
      ...pin,
      requiredSpecialists,
      ledger: partialLedger,
      fixture: 'clean',
      handler,
    });
    expect(handler.mock.calls.map(([node]) => node.id)).toEqual(['beta', 'join', 'finish']);
    expect(result.outcome).toBe('succeeded');
  });

  it('does not treat routing or arbitrator nodes as required specialist nodes', async () => {
    const graph = JSON.parse(bytes.toString());
    graph.nodes[2] = {
      id: 'alpha',
      type: 'arbitrator',
      dependsOn: ['fork'],
      config: {
        agent: 'alpha',
        manifestVersion: '1.2.3',
        timeoutMs: 30_000,
        maxCostMicrousd: 1_000,
      },
    };
    const documentBytes = Buffer.from(JSON.stringify(graph));
    const handler = vi.fn(async () => 'succeeded' as const);
    await expect(
      runCustomWorkflowSmoke({
        ...pinnedInput(documentBytes),
        requiredSpecialists: [requiredSpecialists[0]!],
        fixture: 'clean',
        handler,
      }),
    ).rejects.toThrow('Required specialist pin is missing or conflicting: alpha');
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects each mismatched scope and pin before invoking a handler', async () => {
    const handler = vi.fn(async () => 'succeeded' as const);
    const cases = [
      { tenant: 'tenant-b' },
      { approval: { ...approval, key: 'other' } },
      { approval: { ...approval, version: 2 } },
      { approval: { ...approval, contentDigest: 'a'.repeat(64) } },
      { identity: { ...identity, key: 'other' }, approval: { ...approval, key: 'other' } },
      { identity: { ...identity, version: 2 }, approval: { ...approval, version: 2 } },
      {
        identity: { ...identity, contentDigest: 'a'.repeat(64) },
        approval: { ...approval, contentDigest: 'a'.repeat(64) },
      },
      { ledger: { ...ledger, version: 2 } },
      { ledger: { ...ledger, records: [success('fork')] } },
    ];
    for (const changed of cases) {
      await expect(
        runCustomWorkflowSmoke({ ...input(), ...changed, fixture: 'clean', handler }),
      ).rejects.toThrow();
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects invalid dependencies and publication even when their bytes are approved', async () => {
    const handler = vi.fn(async () => 'succeeded' as const);
    const graph = JSON.parse(bytes.toString());
    for (const change of [
      () => {
        graph.nodes[1].dependsOn = ['missing'];
      },
      () => {
        graph.nodes[1] = {
          id: 'fork',
          type: 'publisher',
          dependsOn: ['start'],
          config: { channel: 'github', mode: 'dry_run', timeoutMs: 1 },
        };
      },
    ]) {
      change();
      const altered = Buffer.from(JSON.stringify(graph));
      const pin = { ...identity, contentDigest: digest(altered) };
      await expect(
        runCustomWorkflowSmoke({
          ...input(),
          documentBytes: altered,
          identity: pin,
          approval: { tenant: 'tenant-a', ...pin },
          fixture: 'clean',
          handler,
        }),
      ).rejects.toThrow();
      graph.nodes[1] = JSON.parse(bytes.toString()).nodes[1];
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('propagates handler failures and rejects invalid handler results', async () => {
    await expect(
      runCustomWorkflowSmoke({
        ...input(),
        fixture: 'clean',
        handler: async () => {
          throw new Error('handler failed');
        },
      }),
    ).rejects.toThrow('handler failed');
    await expect(
      runCustomWorkflowSmoke({
        ...input(),
        fixture: 'clean',
        handler: async () => 'invalid' as never,
      }),
    ).rejects.toThrow();
  });
});
