import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { replayWorkflowGraph, WorkflowDocumentSchema } from '@ctr/core';
import { describe, expect, it } from 'vitest';
import {
  runArchitectureRoadmapSmoke,
  type SmokeInput,
} from '../src/architecture-roadmap-workflow-smoke.js';

const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-architecture-roadmap-v1.json', import.meta.url),
    'utf8',
  ),
);

const fixture = (changeId: string, text: string): SmokeInput => ({
  document,
  change: { id: changeId, description: `${text} change` },
  projectRecords: [
    { id: 'issue-shared', changeId, kind: 'issue', text: `${text} issue` },
    { id: 'roadmap-shared', changeId, kind: 'roadmap', text: `${text} roadmap` },
    { id: 'unrelated-shared', changeId: `${changeId}-other`, kind: 'issue', text: 'Unrelated' },
  ],
});

const deferred = () => {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const replay = (
  input: SmokeInput,
  result: Awaited<ReturnType<typeof runArchitectureRoadmapSmoke>>,
) => {
  const parsed = WorkflowDocumentSchema.parse(input.document);
  const digest = createHash('sha256').update(JSON.stringify(parsed)).digest('hex');
  return replayWorkflowGraph(parsed, digest, result.ledger);
};

describe('concurrent roadmap evidence isolation', () => {
  it('keeps simultaneous runs and specialist copies isolated through interleaved completion', async () => {
    const a = fixture('change-a', 'Project A');
    const b = fixture('change-b', 'Project B');
    const aArchRelease = deferred();
    const aSpecRelease = deferred();
    const bArchRelease = deferred();
    const bSpecRelease = deferred();
    const aArchStarted = deferred();
    const aSpecStarted = deferred();
    const bArchStarted = deferred();
    const bSpecStarted = deferred();

    const makeHandler =
      (
        started: ReturnType<typeof deferred>,
        release: ReturnType<typeof deferred>,
        specialist: string,
        mutate = false,
      ) =>
      async (input: { change: SmokeInput['change']; evidence: SmokeInput['projectRecords'] }) => {
        started.resolve();
        if (mutate) input.evidence[0]!.text = `${specialist} mutated its copy`;
        await release.promise;
        const summary = `${specialist}: ${input.change.id}:${input.change.description}:${input.evidence.map((record) => record.text).join('|')}`;
        return { summary };
      };

    const runA = runArchitectureRoadmapSmoke(a, {
      archGuard: makeHandler(aArchStarted, aArchRelease, 'A ArchGuard', true),
      specTrace: makeHandler(aSpecStarted, aSpecRelease, 'A SpecTrace'),
    });
    const runB = runArchitectureRoadmapSmoke(b, {
      archGuard: makeHandler(bArchStarted, bArchRelease, 'B ArchGuard'),
      specTrace: makeHandler(bSpecStarted, bSpecRelease, 'B SpecTrace'),
    });
    await Promise.all([
      aArchStarted.promise,
      aSpecStarted.promise,
      bArchStarted.promise,
      bSpecStarted.promise,
    ]);

    a.projectRecords[0]!.text = 'Caller A changed after dispatch';
    b.projectRecords[1]!.text = 'Caller B changed after dispatch';
    b.change.description = 'Caller B changed description after dispatch';

    // Complete across runs in a deliberately interleaved order.
    aArchRelease.resolve();
    bSpecRelease.resolve();
    aSpecRelease.resolve();
    bArchRelease.resolve();

    const [resultA, resultB] = await Promise.all([runA, runB]);
    expect(resultA.outcome).toBe('completed');
    expect(resultB.outcome).toBe('completed');
    expect(resultA.joined).toEqual([
      {
        specialist: 'arch-guard',
        evidenceIds: ['issue-shared', 'roadmap-shared'],
        summary:
          'A ArchGuard: change-a:Project A change:A ArchGuard mutated its copy|Project A roadmap',
      },
      {
        specialist: 'spec-trace',
        evidenceIds: ['issue-shared', 'roadmap-shared'],
        summary: 'A SpecTrace: change-a:Project A change:Project A issue|Project A roadmap',
      },
    ]);
    expect(resultB.joined).toEqual([
      {
        specialist: 'arch-guard',
        evidenceIds: ['issue-shared', 'roadmap-shared'],
        summary: 'B ArchGuard: change-b:Project B change:Project B issue|Project B roadmap',
      },
      {
        specialist: 'spec-trace',
        evidenceIds: ['issue-shared', 'roadmap-shared'],
        summary: 'B SpecTrace: change-b:Project B change:Project B issue|Project B roadmap',
      },
    ]);
    expect(resultA.trace.slice(-2)).toEqual(['join', 'finish']);
    expect(resultB.trace.slice(-2)).toEqual(['join', 'finish']);
    expect(replay(a, resultA)).toEqual(resultA.graph);
    expect(replay(b, resultB)).toEqual(resultB.graph);
    expect(replay(a, resultA).completed).toHaveLength(7);
    expect(replay(b, resultB).completed).toHaveLength(7);
  });

  it('keeps one rejected branch in its own ledger while the other run completes', async () => {
    const a = fixture('change-a', 'Project A');
    const b = fixture('change-b', 'Project B');
    const rejectA = deferred();
    const finishA = deferred();
    const finishBArch = deferred();
    const finishBSpec = deferred();
    const aStarted = deferred();
    const aOtherStarted = deferred();
    const bArchStarted = deferred();
    const bSpecStarted = deferred();

    const failure = async () => {
      aStarted.resolve();
      await rejectA.promise;
      throw new Error('synthetic ArchGuard failure');
    };
    const delayed =
      (
        started: ReturnType<typeof deferred>,
        release: ReturnType<typeof deferred>,
        summary: string,
      ) =>
      async () => {
        started.resolve();
        await release.promise;
        return { summary };
      };

    const runA = runArchitectureRoadmapSmoke(a, {
      archGuard: failure,
      specTrace: delayed(aOtherStarted, finishA, 'A SpecTrace'),
    });
    const runB = runArchitectureRoadmapSmoke(b, {
      archGuard: delayed(bArchStarted, finishBArch, 'B ArchGuard'),
      specTrace: delayed(bSpecStarted, finishBSpec, 'B SpecTrace'),
    });
    await Promise.all([
      aStarted.promise,
      aOtherStarted.promise,
      bArchStarted.promise,
      bSpecStarted.promise,
    ]);
    rejectA.resolve();
    finishBSpec.resolve();
    finishBArch.resolve();
    const resultB = await runB;
    finishA.resolve();
    const resultA = await runA;

    expect(resultA.outcome).toBe('failed');
    expect(resultA.ledger.records).toContainEqual({ nodeId: 'arch-guard', status: 'failed' });
    expect(resultA.graph.prevented).toEqual(['finish', 'join']);
    expect(resultA.joined).toBeUndefined();
    expect(resultB.outcome).toBe('completed');
    expect(resultB.joined?.map((item) => item.specialist)).toEqual(['arch-guard', 'spec-trace']);
    expect(replay(a, resultA)).toEqual(resultA.graph);
    expect(replay(b, resultB)).toEqual(resultB.graph);
    expect(replay(a, resultA).completed).toHaveLength(5);
    expect(replay(a, resultA).prevented).toEqual(['finish', 'join']);
    expect(replay(b, resultB).completed).toHaveLength(7);
    expect(replay(b, resultB).prevented).toEqual([]);
  });
});
