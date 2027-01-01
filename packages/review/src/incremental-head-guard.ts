import {
  runIncrementalWorkflowSmoke,
  type IncrementalSmokeHandlers,
} from './incremental-workflow-smoke.js';
import type { IncrementalReviewInput } from './incremental-plan.js';

export interface IncrementalHeadScope {
  readonly tenantId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
}

export interface IncrementalHeadReader {
  readCurrentHead(scope: IncrementalHeadScope): Promise<string>;
}

const validHeadSha = (headSha: unknown): headSha is string =>
  typeof headSha === 'string' && /^[0-9a-f]{40}$/i.test(headSha);

/** Internal opt-in smoke wrapper that suppresses outcomes across observed head drift. */
export async function runIncrementalWorkflowSmokeWithHeadGuard(
  inputDocument: unknown,
  contentDigest: string,
  input: IncrementalReviewInput,
  handlers: IncrementalSmokeHandlers,
  scope: IncrementalHeadScope,
  reader: IncrementalHeadReader,
) {
  const readMatchingHead = async () => {
    const observed = await reader.readCurrentHead({
      tenantId: scope.tenantId,
      repository: scope.repository,
      pullRequestNumber: scope.pullRequestNumber,
    });
    if (!validHeadSha(observed) || observed !== input.headSha) {
      throw new Error('Current pull request head is unavailable or changed');
    }
  };

  const guardedHandlers: IncrementalSmokeHandlers = {
    specialist: async (request) => {
      await readMatchingHead();
      return handlers.specialist(request);
    },
    verify: async (request) => {
      await readMatchingHead();
      return handlers.verify(request);
    },
  };

  let result: Awaited<ReturnType<typeof runIncrementalWorkflowSmoke>>;
  let initialHeadMatches = true;
  try {
    await readMatchingHead();
    result = await runIncrementalWorkflowSmoke(
      inputDocument,
      contentDigest,
      input,
      guardedHandlers,
    );
  } catch {
    initialHeadMatches = false;
    result = await runIncrementalWorkflowSmoke(inputDocument, contentDigest, input, {
      specialist: async () => {
        throw new Error('Current pull request head is unavailable or changed');
      },
      verify: async () => {
        throw new Error('Current pull request head is unavailable or changed');
      },
    });
  }

  let releaseHeadMatches = initialHeadMatches;
  try {
    await readMatchingHead();
  } catch {
    releaseHeadMatches = false;
  }
  if (releaseHeadMatches) return result;

  return {
    ...result,
    outcome: 'failed' as const,
    trace: result.trace.filter((nodeId) => nodeId !== 'finish'),
    graph: {
      ...result.graph,
      completed: result.graph.completed.filter((nodeId) => nodeId !== 'finish'),
      prevented: [...new Set([...result.graph.prevented, 'finish'])].sort(),
    },
    verifications: [],
  };
}
