import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('feedback architecture documentation', () => {
  const doc = readFileSync(
    new URL('../../../docs/architecture/feedback-signals.md', import.meta.url),
    'utf8',
  );

  it('describes the evidence required for an applied suggestion', () => {
    expect(doc).toMatch(/human-authored commit/i);
    expect(doc).toMatch(/parent diff[^.]*original reviewed lines[^.]*suggestion[^.]*anchor/i);
    expect(doc).toMatch(/resulting file[^.]*match[^.]*anchor/i);
    expect(doc).toContain('../../packages/github-app/README.md#feedback-signals');
  });

  it('scopes ghost filtering and assigns suggestion authorship verification to the caller', () => {
    expect(doc).toMatch(
      /webhook senders and reaction users with the `ghost` login produce no signal/i,
    );
    expect(doc).toMatch(
      /for applied suggestions, the caller must verify human authorship and exclude the `ghost` account/i,
    );
  });
});
