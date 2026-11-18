import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('feedback signal entry point', () => {
  it('keeps the feedback mappers off the dependency-free main entry used by the CLIs', () => {
    const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    expect(index).not.toContain('feedback-signals');
    const manifest = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { exports: Record<string, { default: string }> };
    expect(manifest.exports['./feedback-signals']?.default).toBe('./dist/feedback-signals.js');
  });
});
