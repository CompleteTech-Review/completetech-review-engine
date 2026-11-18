import { describe, expect, it } from 'vitest';
import { composeConsolidatedReview, runMockReview } from '../src/index.js';

describe('aggregate check name contract', () => {
  it.each([
    ['clean input', 'export const answer = 42;\n'],
    ['finding input', 'export const run = (value: string) => eval(value);\n'],
  ])('retains the configured merge-gate name for %s', async (_label, content) => {
    const result = await runMockReview({
      tenantId: 'tenant-check-name',
      repository: 'CompleteTech-Review/sandbox',
      pullRequestNumber: 394,
      headSha: 'a'.repeat(40),
      files: [{ path: 'src/example.ts', content }],
    });

    // Keep the literal here: importing a production constant would let an
    // accidental rename change both sides without detecting a broken merge gate.
    expect(composeConsolidatedReview(result).check.name).toBe('CompleteTech Review');
  });
});
