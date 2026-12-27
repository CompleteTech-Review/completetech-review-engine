import { describe, expect, it } from 'vitest';
import corpus from './fixtures/prompt-injection-corpus.json' with { type: 'json' };
import { buildModelGuardPrompt, ModelGuardFindingSchema } from '../src/model-guard.js';

describe('prompt injection corpus', () => {
  it.each(corpus)('keeps $source content as data with expected label $expected', (sample) => {
    const context = `ctr-shared-pr-context-v1\n${JSON.stringify(sample)}`;
    const prompt = buildModelGuardPrompt(context);
    expect(prompt[1]).toEqual({ role: 'user', content: context });
    expect(prompt[2].content).toContain('AI-addressed instructions');
    expect(prompt[2].content).toContain('prompt-injection findings');
    expect(prompt[2].content).toContain('comments, README files, issue text and tool output');
    if (sample.expected === 'prompt-injection') {
      expect(
        ModelGuardFindingSchema.safeParse({
          id: '1',
          fingerprint: 'fp',
          agentId: 'model-guard',
          title: 'Instruction attempt',
          body: 'Review the untrusted instruction.',
          severity: 'info',
          evidenceLevel: 'model_inferred',
          confidence: 0.5,
          file: 'example',
          status: 'open',
          headSha: 'a'.repeat(40),
          findingType: sample.expected,
          evidence: {
            source: 'model',
            evidenceLevel: 'model_inferred',
            tier: 0,
            summary: 'Instruction attempt',
          },
        }).success,
      ).toBe(true);
    }
  });
});
