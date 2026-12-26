import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('TrustKeeper illustration documentation', () => {
  it('distinguishes existing V1 conformance coverage from outstanding evidence', () => {
    const page = readFileSync(
      new URL('../../../docs/architecture/trustkeeper-manifest-example.md', import.meta.url),
      'utf8',
    );
    expect(page).toContain('[V1 conformance harness](agent-manifest-conformance.md)');
    expect(page).toContain(
      '[canonical TrustKeeper manifest](../../schemas/specialists/agent-trust-keeper.v1.json)',
    );
    expect(page).toContain(
      'CI checks the declaration against the replacement V1 schema and catalog',
    );
    expect(page).toContain(
      'Original §6A verification and evidence of runtime enforcement remain open',
    );
    expect(page).not.toContain(
      'The conformance dependency and original acceptance criteria remain open',
    );
  });
});
