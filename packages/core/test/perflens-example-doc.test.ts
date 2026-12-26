import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const architecture = new URL('../../../docs/architecture/', import.meta.url);

describe('PerfLens example documentation', () => {
  it('distinguishes the existing CI conformance check from original specification comparison', () => {
    const example = readFileSync(new URL('perflens-manifest-example.md', architecture), 'utf8');
    const guide = new URL('agent-manifest-conformance.md', architecture);
    expect(readFileSync(fileURLToPath(guide), 'utf8')).toContain('verify-core');
    expect(example).toContain('(agent-manifest-conformance.md)');
    expect(example).toMatch(
      /CI already checks the canonical PerfLens declaration against the published schema and runtime parser/,
    );
    expect(example).toMatch(
      /comparison with the original §6 and §6A depends on recovering the source under #236/i,
    );
  });
});
