import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('SignalWatch example documentation', () => {
  it('distinguishes the implemented V1 checks from original-spec verification', () => {
    const doc = readFileSync(
      new URL('../../../docs/architecture/signalwatch-manifest-example.md', import.meta.url),
      'utf8',
    ).replace(/\s+/g, ' ');
    expect(doc).toMatch(/\[V1 conformance harness\]\(agent-manifest-conformance\.md\)/);
    expect(doc).toMatch(/checks the canonical SignalWatch declaration/);
    expect(doc).toMatch(/verification against the original §6 and §6A.*#236/i);
    expect(doc).not.toMatch(/open (?:conformance )?dependency/);
  });
});
