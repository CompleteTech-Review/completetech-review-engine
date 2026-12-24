import type { WorkflowDocument, WorkflowNode } from '../../src/workflow-document.js';

type ModelTurn = Extract<WorkflowNode, { type: 'model_turn' }>;
type ModelPin = Pick<ModelTurn['config'], 'provider' | 'model' | 'modelRevision'>;
const pin: ModelPin = {
  provider: 'sample-provider',
  model: 'sample-model',
  modelRevision: 'rev-a',
};
const otherPin: ModelPin = { ...pin, provider: 'other-sample-provider' };

function modelTurn(
  id: string,
  dependsOn: string[],
  context: ModelTurn['config']['context'],
  modelPin: ModelPin = pin,
): ModelTurn {
  return {
    id,
    type: 'model_turn',
    dependsOn,
    config: {
      ...modelPin,
      context,
      maxOutputTokens: 128,
      timeoutMs: 1_000,
      maxCostMicrousd: 1_000,
    },
  };
}

export function workflowFixture(
  pinOverride: Partial<ModelPin> = {},
  extraPredecessors: string[] = [],
) {
  const followUp = modelTurn('follow-up', ['draft', ...extraPredecessors], 'continued', {
    ...pin,
    ...pinOverride,
  });
  const document: WorkflowDocument = {
    schemaVersion: 1,
    key: 'synthetic-context-patterns',
    version: 1,
    nodes: [
      { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
      followUp,
      modelTurn('independent', ['start'], 'fresh', otherPin),
      modelTurn('draft', ['start'], 'fresh'),
      modelTurn('fresh-look', ['draft'], 'fresh', otherPin),
      {
        id: 'finish',
        type: 'finish',
        dependsOn: ['follow-up', 'independent', 'fresh-look'],
        config: {},
      },
    ],
  };
  return { document, followUp };
}
