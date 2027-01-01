import {
  replayWorkflowGraph,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';
import type { Stage } from './stage-graph';

/** Project validated terminal ledger evidence into the static review preview. */
export function ledgerStages(
  document: WorkflowDocument,
  contentDigest: string,
  ledger: WorkflowCompletionLedger,
): Stage[] {
  const replay = replayWorkflowGraph(document, contentDigest, ledger);
  const records = new Map(ledger.records.map(({ nodeId, status }) => [nodeId, status]));
  const completed = new Set(replay.completed);
  const prevented = new Set(replay.prevented);

  return document.nodes.map((node) => {
    const readableType = node.type.replaceAll('_', ' ');
    const readableId = node.id.replaceAll('-', ' ');
    const stage: Stage = {
      id: node.id,
      name: `${readableId[0]?.toUpperCase()}${readableId.slice(1)} (${readableType})`,
      dependsOn: node.dependsOn,
    };
    if (completed.has(node.id))
      stage.status = records.get(node.id) === 'succeeded' ? 'completed' : 'failed';
    else if (prevented.has(node.id)) stage.status = 'blocked';
    return stage;
  });
}
