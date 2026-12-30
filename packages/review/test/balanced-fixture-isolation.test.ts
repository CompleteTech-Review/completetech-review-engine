import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { WorkflowDocumentSchema } from '@ctr/core';
import { describe, expect, it, vi } from 'vitest';
import { runBalancedWorkflowSmoke, type BalancedFixture } from '../src/balanced-workflow-smoke.js';

const rawDocument = readFileSync(
  new URL('../../../docs/examples/workflow-balanced-v1.json', import.meta.url),
  'utf8',
);

interface MutableFixture {
  revision: string;
  diff: string;
}

interface ParsedDocument {
  schemaVersion: number;
  key: string;
  version: number;
  nodes: { id: string; dependsOn: string[] }[];
}

function loadDocument(): ParsedDocument {
  return JSON.parse(rawDocument) as ParsedDocument;
}

function digestGraph(graph: unknown): string {
  return createHash('sha256').update(JSON.stringify(graph)).digest('hex');
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('balanced workflow smoke fixture isolation', () => {
  it('keeps the original revision, diff and standard result across decision and verification when caller and handlers mutate inputs', async () => {
    const document = loadDocument();
    const expectedDigest = digestGraph(WorkflowDocumentSchema.parse(document));
    const callerFixture: MutableFixture = {
      revision: 'fixture-revision-v1',
      diff: 'synthetic changed diff',
    };
    const originalSnapshot = { ...callerFixture };
    const gate = createDeferred<void>();
    const receivedObjects: BalancedFixture[] = [];
    const seen: { stage: string; fixture: BalancedFixture; standardResult?: string }[] = [];

    const standard = vi.fn(async (input: { fixture: BalancedFixture; nodeId: 'standard' }) => {
      receivedObjects.push(input.fixture);
      seen.push({ stage: 'standard', fixture: { ...input.fixture } });
      await gate.promise;
      const mutableInput = input as { fixture: MutableFixture };
      mutableInput.fixture.revision = 'mutated-by-standard';
      mutableInput.fixture.diff = 'diff-mutated-by-standard';
      mutableInput.fixture = { revision: 'replaced-by-standard', diff: 'replaced-diff' };
      return 'standard result';
    });

    const decide = vi.fn(async (input: { fixture: BalancedFixture; standardResult: string }) => {
      receivedObjects.push(input.fixture);
      seen.push({
        stage: 'decide',
        fixture: { ...input.fixture },
        standardResult: input.standardResult,
      });
      const mutableInput = input as { fixture: MutableFixture; standardResult: string };
      mutableInput.fixture.revision = 'mutated-by-decide';
      mutableInput.fixture.diff = 'diff-mutated-by-decide';
      mutableInput.fixture = { revision: 'replaced-by-decide', diff: 'replaced-diff' };
      mutableInput.standardResult = 'mutated standard result';
      return true;
    });

    const verification = vi.fn(
      async (input: { fixture: BalancedFixture; nodeId: 'verify'; standardResult: string }) => {
        receivedObjects.push(input.fixture);
        seen.push({
          stage: 'verify',
          fixture: { ...input.fixture },
          standardResult: input.standardResult,
        });
        const mutableInput = input as { fixture: MutableFixture; standardResult: string };
        mutableInput.fixture.revision = 'mutated-by-verify';
        mutableInput.fixture.diff = 'diff-mutated-by-verify';
        mutableInput.fixture = { revision: 'replaced-by-verify', diff: 'replaced-diff' };
        mutableInput.standardResult = 'mutated-verify standard result';
        return 'verification result';
      },
    );

    const run = runBalancedWorkflowSmoke(document, callerFixture, {
      standard,
      decide,
      verification,
    });

    callerFixture.revision = 'mutated-by-caller';
    callerFixture.diff = 'diff-mutated-by-caller';
    gate.resolve();

    const result = await run;

    expect(seen).toEqual([
      { stage: 'standard', fixture: originalSnapshot },
      { stage: 'decide', fixture: originalSnapshot, standardResult: 'standard result' },
      { stage: 'verify', fixture: originalSnapshot, standardResult: 'standard result' },
    ]);
    expect(receivedObjects).toHaveLength(3);
    expect(receivedObjects[0]).not.toBe(callerFixture);
    expect(receivedObjects[1]).not.toBe(callerFixture);
    expect(receivedObjects[2]).not.toBe(callerFixture);
    expect(receivedObjects[1]).not.toBe(receivedObjects[0]);
    expect(receivedObjects[2]).not.toBe(receivedObjects[0]);
    expect(receivedObjects[2]).not.toBe(receivedObjects[1]);

    expect(result.status).toBe('completed');
    expect(result.trace).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'standard', status: 'succeeded' },
      { nodeId: 'verify', status: 'succeeded' },
      { nodeId: 'finish', status: 'succeeded' },
    ]);
    expect(result.replay).toEqual({
      ready: [],
      waiting: [],
      prevented: [],
      completed: ['finish', 'standard', 'start', 'verify'],
    });
    expect(result.contentDigest).toBe(expectedDigest);
  });

  it('preserves snapshot isolation and the bypass graph digest when verification is skipped', async () => {
    const document = loadDocument();
    const parsedDocument = WorkflowDocumentSchema.parse(document);
    const fullDigest = digestGraph(parsedDocument);
    const bypassDocument = WorkflowDocumentSchema.parse({
      ...parsedDocument,
      nodes: parsedDocument.nodes
        .filter((node) => node.id !== 'verify')
        .map((node) => (node.id === 'finish' ? { ...node, dependsOn: ['standard'] } : node)),
    });
    const expectedBypassDigest = digestGraph(bypassDocument);
    expect(expectedBypassDigest).not.toBe(fullDigest);

    const callerFixture: MutableFixture = {
      revision: 'fixture-revision-v1',
      diff: 'synthetic clean diff',
    };
    const originalSnapshot = { ...callerFixture };
    const gate = createDeferred<void>();
    const receivedObjects: BalancedFixture[] = [];
    const seen: { stage: string; fixture: BalancedFixture; standardResult?: string }[] = [];

    const standard = vi.fn(async (input: { fixture: BalancedFixture; nodeId: 'standard' }) => {
      receivedObjects.push(input.fixture);
      seen.push({ stage: 'standard', fixture: { ...input.fixture } });
      await gate.promise;
      const mutableInput = input as { fixture: MutableFixture };
      mutableInput.fixture.revision = 'mutated-by-standard';
      mutableInput.fixture.diff = 'diff-mutated-by-standard';
      return 'clean standard result';
    });

    const decide = vi.fn(async (input: { fixture: BalancedFixture; standardResult: string }) => {
      receivedObjects.push(input.fixture);
      seen.push({
        stage: 'decide',
        fixture: { ...input.fixture },
        standardResult: input.standardResult,
      });
      const mutableInput = input as { fixture: MutableFixture; standardResult: string };
      mutableInput.fixture.revision = 'mutated-by-decide';
      mutableInput.fixture.diff = 'diff-mutated-by-decide';
      mutableInput.standardResult = 'mutated clean result';
      return false;
    });

    const verification = vi.fn(async () => 'should not run');

    const run = runBalancedWorkflowSmoke(document, callerFixture, {
      standard,
      decide,
      verification,
    });

    callerFixture.revision = 'mutated-by-caller';
    callerFixture.diff = 'diff-mutated-by-caller';
    gate.resolve();

    const result = await run;

    expect(seen).toEqual([
      { stage: 'standard', fixture: originalSnapshot },
      { stage: 'decide', fixture: originalSnapshot, standardResult: 'clean standard result' },
    ]);
    expect(receivedObjects).toHaveLength(2);
    expect(receivedObjects[0]).not.toBe(callerFixture);
    expect(receivedObjects[1]).not.toBe(callerFixture);
    expect(receivedObjects[1]).not.toBe(receivedObjects[0]);
    expect(verification).not.toHaveBeenCalled();

    expect(result.status).toBe('completed');
    expect(result.trace).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'standard', status: 'succeeded' },
      { nodeId: 'finish', status: 'succeeded' },
    ]);
    expect(result.replay).toEqual({
      ready: [],
      waiting: [],
      prevented: [],
      completed: ['finish', 'standard', 'start'],
    });
    expect(result.contentDigest).toBe(expectedBypassDigest);
  });
});
