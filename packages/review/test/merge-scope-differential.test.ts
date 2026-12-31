import { describe, expect, it, vi } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';
import { createMergeGroupScopedExecution } from '../src/merge-group-scoped-execution.js';

const prHead = 'a'.repeat(40);
const groupHead = 'b'.repeat(40);
const prTree = 'c'.repeat(40);
const differentTree = '9'.repeat(40);
const inputs = {
  baseSha: 'd'.repeat(40),
  effectivePolicyDigest: 'e'.repeat(64),
  reviewInputsDigest: 'f'.repeat(64),
};
const sameContext = '1'.repeat(64);
const changedContext = '2'.repeat(64);

const PATH_A = 'pkg-a/index.ts';
const PATH_B = 'pkg-b/index.ts';
const PATH_C = 'pkg-c/index.ts';
const PATHS = [PATH_A, PATH_B, PATH_C] as const;
const RENAMED_TARGET = 'moved/index.ts';
const UNRELATED_ADDITION = 'docs/index.ts';

interface ChangeEntry {
  readonly path: string;
  readonly previousPath?: string;
}

interface AgentScope {
  readonly id: string;
  readonly paths: readonly string[];
}

function enumerateSubsets(paths: readonly string[]): string[][] {
  const subsets: string[][] = [];
  for (let mask = 0; mask < 1 << paths.length; mask++) {
    subsets.push(paths.filter((_, index) => (mask & (1 << index)) !== 0));
  }
  return subsets;
}

/** Direct set-intersection oracle; intentionally does not call the planner. */
function expectedAgentIds(
  agents: readonly AgentScope[],
  changes: readonly ChangeEntry[],
): string[] {
  const touched = new Set<string>();
  for (const change of changes) {
    touched.add(change.path);
    if (change.previousPath !== undefined) touched.add(change.previousPath);
  }
  return agents
    .filter((agent) => agent.paths.some((agentPath) => touched.has(agentPath)))
    .map((agent) => agent.id)
    .sort();
}

const delivery = {
  action: 'checks_requested' as const,
  installationId: 1,
  repositoryId: 2,
  headSha: groupHead,
};

function makeSource(mergeGroupTreeSha: string) {
  return {
    installationId: 1,
    repositoryId: 2,
    pullRequestNumber: 3,
    runId: 'run-1',
    prHeadSha: prHead,
    prTreeSha: prTree,
    mergeGroupHeadSha: groupHead,
    mergeGroupTreeSha,
    reviewedInputs: inputs,
    mergeGroupInputs: inputs,
    check: {
      name: AGGREGATE_CHECK_NAME,
      head_sha: prHead,
      status: 'completed' as const,
      conclusion: 'success' as const,
      output: { title: 'Review', summary: 'No blocking findings', text: 'Details' },
    },
  };
}

function makeComparison(options: {
  agents: readonly AgentScope[];
  changes: readonly ChangeEntry[];
  mergeGroupTreeSha: string;
  groupContextDigest?: string;
}) {
  return {
    baseSha: inputs.baseSha,
    headSha: groupHead,
    prHeadSha: prHead,
    prTreeSha: prTree,
    mergeGroupTreeSha: options.mergeGroupTreeSha,
    changes: [...options.changes],
    agents: options.agents.map((agent) => ({ id: agent.id, paths: [...agent.paths] })),
    reviewedContextDigest: sameContext,
    groupContextDigest: options.groupContextDigest ?? sameContext,
  };
}

function fixture() {
  let current: CheckRunRecord;
  const dispatched: { agentId: string; headSha: string }[] = [];
  const writer: CheckRunWriter = {
    create: vi.fn(
      async (request) =>
        (current = {
          id: 10,
          name: request.name,
          headSha: request.head_sha,
          externalId: request.external_id,
          status: 'queued',
          conclusion: null,
          detailsUrl: request.details_url,
        }),
    ),
    get: vi.fn(async () => current),
    update: vi.fn(
      async (_id, request) =>
        (current = {
          ...current,
          status: request.status,
          conclusion: request.status === 'completed' ? request.conclusion : null,
        }),
    ),
  };
  const specialist = vi.fn(async ({ agentId, headSha }) => {
    dispatched.push({ agentId, headSha });
    return { agentId, headSha };
  });
  return {
    dispatched,
    specialist,
    writer,
    execute: createMergeGroupScopedExecution(writer, 'https://app.example.test', specialist),
  };
}

const CHANGE_SCENARIOS: readonly {
  readonly name: string;
  readonly changes: readonly ChangeEntry[];
}[] = [
  { name: 'unrelated addition', changes: [{ path: UNRELATED_ADDITION }] },
  { name: 'deletion', changes: [{ path: PATH_B }] },
  { name: 'rename', changes: [{ path: RENAMED_TARGET, previousPath: PATH_A }] },
  {
    name: 'rename with unrelated addition',
    changes: [{ path: RENAMED_TARGET, previousPath: PATH_A }, { path: UNRELATED_ADDITION }],
  },
  { name: 'deletion with modification', changes: [{ path: PATH_B }, { path: PATH_C }] },
];

const ALL_SUBSETS = enumerateSubsets(PATHS);

describe('merge-scope differential execution', () => {
  it('matches direct set intersection across all 8 agent subsets over three paths', async () => {
    expect(ALL_SUBSETS).toHaveLength(8);
    for (const [mask, subset] of ALL_SUBSETS.entries()) {
      const agents: AgentScope[] = [
        { id: `subset-${mask.toString(2).padStart(3, '0')}`, paths: subset },
      ];
      for (const scenario of CHANGE_SCENARIOS) {
        for (const treeSha of [prTree, differentTree]) {
          const expected = expectedAgentIds(agents, scenario.changes);
          const { dispatched, execute, specialist, writer } = fixture();
          const result = await execute(
            makeComparison({ agents, changes: scenario.changes, mergeGroupTreeSha: treeSha }),
            delivery,
            makeSource(treeSha),
          );

          if (expected.length > 0) {
            expect(result).toEqual({
              kind: 'scoped',
              headSha: groupHead,
              completed: expected.map((agentId) => ({ agentId, headSha: groupHead })),
              unfinished: [],
            });
            expect(dispatched).toEqual(
              expected.map((agentId) => ({ agentId, headSha: groupHead })),
            );
            expect(specialist).toHaveBeenCalledTimes(expected.length);
            expect(writer.create).not.toHaveBeenCalled();
            expect(writer.get).not.toHaveBeenCalled();
            expect(writer.update).not.toHaveBeenCalled();
          } else if (treeSha === prTree) {
            expect(result).toMatchObject({
              kind: 'published',
              headSha: groupHead,
              check: { headSha: groupHead, status: 'completed', conclusion: 'success' },
            });
            expect(dispatched).toEqual([]);
            expect(specialist).not.toHaveBeenCalled();
            expect(writer.create).toHaveBeenCalledTimes(1);
            expect(vi.mocked(writer.create).mock.calls[0]?.[0].head_sha).toBe(groupHead);
          } else {
            expect(result).toEqual({
              kind: 'unresolved',
              headSha: groupHead,
              reason: 'tree-or-inputs-differ',
            });
            expect(dispatched).toEqual([]);
            expect(specialist).not.toHaveBeenCalled();
            expect(writer.create).not.toHaveBeenCalled();
            expect(writer.get).not.toHaveBeenCalled();
            expect(writer.update).not.toHaveBeenCalled();
          }
        }
      }
    }
  });

  it('dispatches every overlapping agent once when multiple agents share one path', async () => {
    const sharedInventory: AgentScope[] = [
      ...ALL_SUBSETS.map((subset, mask) => ({
        id: `subset-${mask.toString(2).padStart(3, '0')}`,
        paths: subset,
      })),
      { id: 'shared-alpha', paths: [PATH_A] },
      { id: 'shared-beta', paths: [PATH_A] },
      { id: 'target-only', paths: [RENAMED_TARGET] },
    ];

    for (const scenario of CHANGE_SCENARIOS) {
      const expected = expectedAgentIds(sharedInventory, scenario.changes);
      const { dispatched, execute, specialist, writer } = fixture();
      const result = await execute(
        makeComparison({
          agents: sharedInventory,
          changes: scenario.changes,
          mergeGroupTreeSha: differentTree,
        }),
        delivery,
        makeSource(differentTree),
      );

      if (expected.length > 0) {
        expect(result).toEqual({
          kind: 'scoped',
          headSha: groupHead,
          completed: expected.map((agentId) => ({ agentId, headSha: groupHead })),
          unfinished: [],
        });
        expect(dispatched).toEqual(expected.map((agentId) => ({ agentId, headSha: groupHead })));
        expect(new Set(dispatched.map((call) => call.agentId)).size).toBe(expected.length);
        expect(specialist).toHaveBeenCalledTimes(expected.length);
        expect(writer.create).not.toHaveBeenCalled();
        expect(writer.get).not.toHaveBeenCalled();
        expect(writer.update).not.toHaveBeenCalled();
      } else {
        expect(result).toEqual({
          kind: 'unresolved',
          headSha: groupHead,
          reason: 'tree-or-inputs-differ',
        });
        expect(dispatched).toEqual([]);
        expect(specialist).not.toHaveBeenCalled();
        expect(writer.create).not.toHaveBeenCalled();
      }
    }
  });

  it('distinguishes identical basenames in different directories', async () => {
    const agents: AgentScope[] = [
      { id: 'dir-a', paths: [PATH_A] },
      { id: 'dir-b', paths: [PATH_B] },
      { id: 'dir-c', paths: [PATH_C] },
    ];

    // All paths share basename "index.ts", but changing docs/index.ts overlaps none of them.
    const equalTreeReuse = fixture();
    await expect(
      equalTreeReuse.execute(
        makeComparison({
          agents,
          changes: [{ path: UNRELATED_ADDITION }],
          mergeGroupTreeSha: prTree,
        }),
        delivery,
        makeSource(prTree),
      ),
    ).resolves.toMatchObject({ kind: 'published', headSha: groupHead });
    expect(equalTreeReuse.specialist).not.toHaveBeenCalled();
    expect(equalTreeReuse.writer.create).toHaveBeenCalledTimes(1);

    // Changing only pkg-b/index.ts dispatches only dir-b, never dir-a or dir-c.
    const singleDir = fixture();
    await expect(
      singleDir.execute(
        makeComparison({
          agents,
          changes: [{ path: PATH_B }],
          mergeGroupTreeSha: differentTree,
        }),
        delivery,
        makeSource(differentTree),
      ),
    ).resolves.toEqual({
      kind: 'scoped',
      headSha: groupHead,
      completed: [{ agentId: 'dir-b', headSha: groupHead }],
      unfinished: [],
    });
    expect(singleDir.dispatched).toEqual([{ agentId: 'dir-b', headSha: groupHead }]);
    expect(singleDir.writer.create).not.toHaveBeenCalled();
  });

  it('returns full without specialist or writer calls when context changes', async () => {
    const agents: AgentScope[] = [
      { id: 'shared-alpha', paths: [PATH_A] },
      { id: 'shared-beta', paths: [PATH_A] },
      { id: 'dir-c', paths: [PATH_C] },
    ];
    for (const scenario of CHANGE_SCENARIOS) {
      for (const treeSha of [prTree, differentTree]) {
        const { dispatched, execute, specialist, writer } = fixture();
        await expect(
          execute(
            makeComparison({
              agents,
              changes: scenario.changes,
              mergeGroupTreeSha: treeSha,
              groupContextDigest: changedContext,
            }),
            delivery,
            makeSource(treeSha),
          ),
        ).resolves.toEqual({ kind: 'full', headSha: groupHead });
        expect(dispatched).toEqual([]);
        expect(specialist).not.toHaveBeenCalled();
        expect(writer.create).not.toHaveBeenCalled();
        expect(writer.get).not.toHaveBeenCalled();
        expect(writer.update).not.toHaveBeenCalled();
      }
    }
  });
});
