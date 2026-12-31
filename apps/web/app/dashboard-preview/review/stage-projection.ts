import {
  replayWorkflowGraph,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';

export type ReviewStageObservation = {
  nodeId: string;
  key: string;
  version: number;
  contentDigest: string;
  status: 'running';
};

export type ProjectedReviewStage = {
  id: string;
  name: string;
  dependsOn: readonly string[];
  status: 'failed' | 'prevented' | 'waiting' | 'ready' | 'running' | 'completed';
};

export type ReviewStageProjection = {
  available: boolean;
  stages: ProjectedReviewStage[];
};

/** Project a pinned workflow and terminal history into display states without performing work. */
export function projectReviewStages(
  document: WorkflowDocument,
  contentDigest: string,
  ledger: WorkflowCompletionLedger,
  observations: readonly ReviewStageObservation[] = [],
): ReviewStageProjection {
  try {
    const replay = replayWorkflowGraph(document, contentDigest, ledger);
    const states = new Map<string, ProjectedReviewStage['status']>();
    const failed = new Set(
      ledger.records.filter((record) => record.status === 'failed').map(({ nodeId }) => nodeId),
    );
    for (const id of replay.completed) states.set(id, failed.has(id) ? 'failed' : 'completed');
    for (const id of replay.prevented) states.set(id, 'prevented');
    for (const id of replay.waiting) states.set(id, 'waiting');
    for (const id of replay.ready) states.set(id, 'ready');

    for (const observation of observations) {
      if (
        observation.key === document.key &&
        observation.version === document.version &&
        observation.contentDigest === contentDigest &&
        states.get(observation.nodeId) === 'ready'
      )
        states.set(observation.nodeId, 'running');
    }

    return {
      available: true,
      stages: document.nodes.map((node) => ({
        id: node.id,
        name: node.id,
        dependsOn: node.dependsOn,
        status: states.get(node.id)!,
      })),
    };
  } catch {
    return { available: false, stages: [] };
  }
}
