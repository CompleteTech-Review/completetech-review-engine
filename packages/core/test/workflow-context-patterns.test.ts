import { describe, expect, it } from 'vitest';
import {
  WorkflowDocumentSchema,
  type WorkflowDocument,
  type WorkflowNode,
} from '../src/workflow-document.js';
import { contextPatternCases, projectFixtureContext } from './support/context-patterns.fixture.js';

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

function workflowFixture(pinOverride: Partial<ModelPin> = {}, extraPredecessors: string[] = []) {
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

describe('workflow document context normalization', () => {
  it('preserves fresh branches and a continued turn with the same pinned model', () => {
    const { document } = workflowFixture();
    expect(WorkflowDocumentSchema.parse(document)).toStrictEqual(document);
  });

  it.each([
    ['provider', { provider: 'other-sample-provider' }],
    ['model', { model: 'other-sample-model' }],
    ['model revision', { modelRevision: 'rev-b' }],
  ] as const)('rejects a continued turn with a different %s', (_field, override) => {
    const { document } = workflowFixture(override);
    expect(WorkflowDocumentSchema.safeParse(document)).toMatchObject({
      success: false,
      error: {
        issues: [
          { message: 'Continued context requires the same pinned provider and model predecessor' },
        ],
      },
    });
  });

  it('rejects a continued turn with two possible predecessors', () => {
    const { document } = workflowFixture({}, ['independent']);
    expect(WorkflowDocumentSchema.safeParse(document)).toMatchObject({
      success: false,
      error: {
        issues: [{ message: 'Continued context requires exactly one model-turn predecessor' }],
      },
    });
  });

  it.each(['Fresh', ' continued '])('rejects a noncanonical context spelling %j', (context) => {
    const { document, followUp } = workflowFixture();
    Object.assign(followUp.config, { context });
    expect(WorkflowDocumentSchema.safeParse(document)).toMatchObject({
      success: false,
      error: { issues: [{ path: ['nodes', 1, 'config', 'context'] }] },
    });
  });
});

describe('synthetic context output examples for issue #98', () => {
  it.each(contextPatternCases)('$name', ({ input, expected }) => {
    const original = structuredClone(input);
    expect(projectFixtureContext(input)).toStrictEqual(expected);
    expect(input).toStrictEqual(original);
  });
});
