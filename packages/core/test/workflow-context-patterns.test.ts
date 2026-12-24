import { describe, expect, it } from 'vitest';
import { WorkflowDocumentSchema } from '../src/workflow-document.js';
import { workflowFixture } from './support/context-patterns.fixture.js';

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

describe('current parser boundary', () => {
  it('rejects findings-only until the schema supports it', () => {
    const { document, followUp } = workflowFixture();
    Object.assign(followUp.config, { context: 'findings-only' });
    expect(WorkflowDocumentSchema.safeParse(document)).toMatchObject({
      success: false,
      error: { issues: [{ path: ['nodes', 1, 'config', 'context'] }] },
    });
  });

  it('rejects continued context from a non-model predecessor', () => {
    const { document, followUp } = workflowFixture();
    followUp.dependsOn = ['start'];
    expect(WorkflowDocumentSchema.safeParse(document)).toMatchObject({
      success: false,
      error: {
        issues: [
          { message: 'Continued context requires the same pinned provider and model predecessor' },
        ],
      },
    });
  });
});
