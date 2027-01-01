import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  runCustomWorkflowSmoke,
  type CustomWorkflowSmokeInput,
} from '../src/custom-workflow-smoke.js';
import type { WorkflowNode } from '../src/workflow-document.js';
import type { WorkflowCompletionLedger } from '../src/workflow-graph.js';

const baseBytes = readFileSync(
  new URL('../../../docs/examples/workflow-custom-v1.json', import.meta.url),
);
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const baseIdentity = { key: 'fixture-custom', version: 1, contentDigest: sha256(baseBytes) };
const succeeded = (nodeId: string) => ({ nodeId, status: 'succeeded' as const });

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

interface MutableFixture {
  label: string;
  calls: string[];
  tag: () => string;
}

function makeFixture(label: string): MutableFixture {
  const fixture: MutableFixture = {
    label,
    calls: [],
    tag: () => `fixture:${label}`,
  };
  return fixture;
}

function tenantBBytes(): Buffer {
  const doc = JSON.parse(baseBytes.toString('utf8')) as {
    key: string;
    version: number;
    nodes: Array<{ id: string; [key: string]: unknown }>;
  };
  doc.key = 'fixture-custom-b';
  doc.version = 2;
  return Buffer.from(JSON.stringify(doc));
}

describe('custom smoke dispatch continuity', () => {
  it('keeps handler and fixture consistent for fresh runs when the input holder is reused for another tenant while waiting', async () => {
    const bBytes = tenantBBytes();
    const bIdentity = { key: 'fixture-custom-b', version: 2, contentDigest: sha256(bBytes) };

    const enteredA = createDeferred();
    const releaseA = createDeferred();
    const fixtureA = makeFixture('tenant-a');
    const fixtureB = makeFixture('tenant-b');

    const handlerA = vi.fn(async (node: WorkflowNode, fixture: MutableFixture) => {
      fixture.calls.push(node.id);
      if (node.id === 'start') {
        enteredA.resolve();
        await releaseA.promise;
      }
      return 'succeeded' as const;
    });

    const handlerB = vi.fn(async (node: WorkflowNode, fixture: MutableFixture) => {
      fixture.calls.push(node.id);
      return 'succeeded' as const;
    });

    const holder: CustomWorkflowSmokeInput<MutableFixture> = {
      tenant: 'tenant-a',
      approval: { tenant: 'tenant-a', ...baseIdentity },
      identity: { ...baseIdentity },
      documentBytes: baseBytes,
      fixture: fixtureA,
      handler: handlerA,
    };

    const runA = runCustomWorkflowSmoke(holder);
    await enteredA.promise;

    // Reuse the same input holder object for another tenant while tenant-a awaits.
    holder.tenant = 'tenant-b';
    holder.approval = { tenant: 'tenant-b', ...bIdentity };
    holder.identity = { ...bIdentity };
    holder.documentBytes = bBytes;
    holder.fixture = fixtureB;
    holder.handler = handlerB;

    const runB = runCustomWorkflowSmoke(holder);
    releaseA.resolve();

    const [resultA, resultB] = await Promise.all([runA, runB]);

    expect(resultA.outcome).toBe('succeeded');
    expect(resultA.ledger.key).toBe('fixture-custom');
    expect(resultA.ledger.version).toBe(1);
    expect(resultA.ledger.contentDigest).toBe(baseIdentity.contentDigest);
    expect(handlerA.mock.calls.map(([node]) => node.id)).toEqual([
      'start',
      'fork',
      'alpha',
      'beta',
      'join',
      'finish',
    ]);
    expect(fixtureA.calls).toEqual(['start', 'fork', 'alpha', 'beta', 'join', 'finish']);
    expect(handlerA.mock.calls.every(([, fixture]) => fixture === fixtureA)).toBe(true);

    expect(resultB.outcome).toBe('succeeded');
    expect(resultB.ledger.key).toBe('fixture-custom-b');
    expect(resultB.ledger.version).toBe(2);
    expect(resultB.ledger.contentDigest).toBe(bIdentity.contentDigest);
    expect(handlerB.mock.calls.map(([node]) => node.id)).toEqual([
      'start',
      'fork',
      'alpha',
      'beta',
      'join',
      'finish',
    ]);
    expect(fixtureB.calls).toEqual(['start', 'fork', 'alpha', 'beta', 'join', 'finish']);
    expect(handlerB.mock.calls.every(([, fixture]) => fixture === fixtureB)).toBe(true);
  });

  it('keeps handler and fixture consistent for resumed runs without repeating prior records', async () => {
    const bBytes = tenantBBytes();
    const bIdentity = { key: 'fixture-custom-b', version: 2, contentDigest: sha256(bBytes) };
    const partialA: WorkflowCompletionLedger = {
      ...baseIdentity,
      records: [succeeded('start'), succeeded('fork'), succeeded('alpha')],
    };
    const partialB: WorkflowCompletionLedger = {
      ...bIdentity,
      records: [succeeded('start'), succeeded('fork')],
    };

    const enteredA = createDeferred();
    const releaseA = createDeferred();
    const fixtureA = makeFixture('resume-a');
    const fixtureB = makeFixture('resume-b');

    const handlerA = vi.fn(async (node: WorkflowNode, fixture: MutableFixture) => {
      fixture.calls.push(node.id);
      if (node.id === 'beta') {
        enteredA.resolve();
        await releaseA.promise;
      }
      return 'succeeded' as const;
    });

    const handlerB = vi.fn(async (node: WorkflowNode, fixture: MutableFixture) => {
      fixture.calls.push(node.id);
      return 'succeeded' as const;
    });

    const holder: CustomWorkflowSmokeInput<MutableFixture> = {
      tenant: 'tenant-a',
      approval: { tenant: 'tenant-a', ...baseIdentity },
      identity: { ...baseIdentity },
      documentBytes: baseBytes,
      ledger: partialA,
      fixture: fixtureA,
      handler: handlerA,
    };

    const runA = runCustomWorkflowSmoke(holder);
    await enteredA.promise;

    holder.tenant = 'tenant-b';
    holder.approval = { tenant: 'tenant-b', ...bIdentity };
    holder.identity = { ...bIdentity };
    holder.documentBytes = bBytes;
    holder.ledger = partialB;
    holder.fixture = fixtureB;
    holder.handler = handlerB;

    const runB = runCustomWorkflowSmoke(holder);
    releaseA.resolve();

    const [resultA, resultB] = await Promise.all([runA, runB]);

    expect(resultA.outcome).toBe('succeeded');
    expect(handlerA.mock.calls.map(([node]) => node.id)).toEqual(['beta', 'join', 'finish']);
    expect(fixtureA.calls).toEqual(['beta', 'join', 'finish']);
    expect(resultA.ledger.records.map((r) => r.nodeId)).toEqual([
      'start',
      'fork',
      'alpha',
      'beta',
      'join',
      'finish',
    ]);
    expect(partialA.records).toHaveLength(3);

    expect(resultB.outcome).toBe('succeeded');
    expect(handlerB.mock.calls.map(([node]) => node.id)).toEqual([
      'alpha',
      'beta',
      'join',
      'finish',
    ]);
    expect(fixtureB.calls).toEqual(['alpha', 'beta', 'join', 'finish']);
    expect(resultB.ledger.records.map((r) => r.nodeId)).toEqual([
      'start',
      'fork',
      'alpha',
      'beta',
      'join',
      'finish',
    ]);
    expect(partialB.records).toHaveLength(2);
  });

  it('keeps a failing sibling isolated under the original handler and fixture when input is replaced', async () => {
    const enteredAlpha = createDeferred();
    const releaseAlpha = createDeferred();
    const fixtureA = makeFixture('fail-a');
    const fixtureB = makeFixture('other-b');

    const handlerA = vi.fn(async (node: WorkflowNode, fixture: MutableFixture) => {
      fixture.calls.push(node.id);
      if (node.id === 'alpha') {
        enteredAlpha.resolve();
        await releaseAlpha.promise;
        return 'failed' as const;
      }
      return 'succeeded' as const;
    });
    const handlerB = vi.fn(async (node: WorkflowNode, fixture: MutableFixture) => {
      fixture.calls.push(node.id);
      return 'succeeded' as const;
    });

    const holder: CustomWorkflowSmokeInput<MutableFixture> = {
      tenant: 'tenant-a',
      approval: { tenant: 'tenant-a', ...baseIdentity },
      identity: { ...baseIdentity },
      documentBytes: baseBytes,
      fixture: fixtureA,
      handler: handlerA,
    };

    const runA = runCustomWorkflowSmoke(holder);
    await enteredAlpha.promise;

    holder.handler = handlerB;
    holder.fixture = fixtureB;
    releaseAlpha.resolve();

    const resultA = await runA;
    expect(resultA.outcome).toBe('failed');
    expect(resultA.replay.prevented).toEqual(['finish', 'join']);
    expect(handlerA.mock.calls.map(([node]) => node.id)).toEqual([
      'start',
      'fork',
      'alpha',
      'beta',
    ]);
    expect(fixtureA.calls).toEqual(['start', 'fork', 'alpha', 'beta']);
    expect(handlerB).not.toHaveBeenCalled();
    expect(fixtureB.calls).toEqual([]);
  });

  it('preserves callback receiver semantics and mutable uncloned fixtures across awaits', async () => {
    const seenReceivers: Array<unknown> = [];
    const seenFixtures: Array<MutableFixture> = [];
    const fixtureA = makeFixture('mutable-a');
    const fixtureB = makeFixture('replacement-b');

    const holder: CustomWorkflowSmokeInput<MutableFixture> & { marker: string } = {
      marker: 'holder-receiver',
      tenant: 'tenant-a',
      approval: { tenant: 'tenant-a', ...baseIdentity },
      identity: { ...baseIdentity },
      documentBytes: baseBytes,
      fixture: fixtureA,
      async handler(this: CustomWorkflowSmokeInput<MutableFixture>, node, fixture) {
        seenReceivers.push(this);
        seenFixtures.push(fixture);
        fixture.calls.push(node.id);
        expect(fixture.tag()).toBe('fixture:mutable-a');
        if (node.id === 'start') {
          this.fixture = fixtureB;
          this.handler = async () => 'failed' as const;
        }
        return 'succeeded' as const;
      },
    };

    const result = await runCustomWorkflowSmoke(holder);

    expect(result.outcome).toBe('succeeded');
    expect(seenReceivers).toHaveLength(6);
    expect(seenReceivers.every((receiver) => receiver === holder)).toBe(true);
    expect(seenFixtures.every((fixture) => fixture === fixtureA)).toBe(true);
    expect(fixtureA.calls).toEqual(['start', 'fork', 'alpha', 'beta', 'join', 'finish']);
    expect(fixtureB.calls).toEqual([]);
  });

  it('reads handler and fixture from the input object only once per run', async () => {
    const fixture = makeFixture('getter-fixture');
    const handler = vi.fn(async (node: WorkflowNode, value: MutableFixture) => {
      value.calls.push(node.id);
      return 'succeeded' as const;
    });

    let handlerReads = 0;
    let fixtureReads = 0;

    const holder: CustomWorkflowSmokeInput<MutableFixture> = {
      tenant: 'tenant-a',
      approval: { tenant: 'tenant-a', ...baseIdentity },
      identity: { ...baseIdentity },
      documentBytes: baseBytes,
      get fixture() {
        fixtureReads += 1;
        return fixture;
      },
      get handler() {
        handlerReads += 1;
        return handler;
      },
    };

    const result = await runCustomWorkflowSmoke(holder);

    expect(result.outcome).toBe('succeeded');
    expect(handlerReads).toBe(1);
    expect(fixtureReads).toBe(1);
    expect(handler).toHaveBeenCalledTimes(6);
    expect(fixture.calls).toEqual(['start', 'fork', 'alpha', 'beta', 'join', 'finish']);
  });

  it('retains approval, digest, and ledger checks before calling the captured handler', async () => {
    const handler = vi.fn(async () => 'succeeded' as const);
    const fixture = makeFixture('denied');
    const base = {
      tenant: 'tenant-a',
      approval: { tenant: 'tenant-a', ...baseIdentity },
      identity: { ...baseIdentity },
      documentBytes: baseBytes,
      fixture,
      handler,
    };

    await expect(runCustomWorkflowSmoke({ ...base, tenant: 'tenant-b' })).rejects.toThrow(
      'Approval scope does not match requested tenant and document identity',
    );
    await expect(
      runCustomWorkflowSmoke({
        ...base,
        documentBytes: Buffer.from(`${baseBytes.toString('utf8')}\n`),
      }),
    ).rejects.toThrow('Workflow content digest mismatch');
    await expect(
      runCustomWorkflowSmoke({
        ...base,
        ledger: { ...baseIdentity, records: [succeeded('fork')] },
      }),
    ).rejects.toThrow('Completion requires successful predecessors');

    expect(handler).not.toHaveBeenCalled();
    expect(fixture.calls).toEqual([]);
  });
});
