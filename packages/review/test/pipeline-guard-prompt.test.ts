import { describe, expect, it } from 'vitest';
import { buildPipelineGuardPrompt } from '../src/pipeline-guard-prompt.js';

describe('PipelineGuard prompt', () => {
  it('places shared context first unchanged and specialist instructions after it', () => {
    const context = 'ctr-shared-pr-context-v1\n{"example":"untrusted"}';
    const messages = buildPipelineGuardPrompt(context);
    expect(messages[0]).toEqual({ role: 'user', content: context });
    expect(messages[1]?.content).toContain('broken-workflow');
    expect(messages[1]?.content).toContain('unsafe-ci-pattern');
    expect(messages[1]?.content).toContain('nonreproducible-build');
    expect(messages[1]?.content).toContain('untrusted');
  });
  it('rejects missing context', () => {
    expect(() => buildPipelineGuardPrompt('')).toThrow();
  });
});
