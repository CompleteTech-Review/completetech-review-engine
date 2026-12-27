import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const pageUrl = new URL(
  '../../../docs/architecture/localeguard-manifest-example.md',
  import.meta.url,
);
const page = readFileSync(pageUrl, 'utf8').replace(/\s+/g, ' ');

describe('LocaleGuard illustration guidance', () => {
  it('points to the checked canonical declaration and explains the limits of that check', () => {
    for (const link of [
      'agent-manifest-conformance.md',
      '../../schemas/specialists/agent-locale-guard.v1.json',
    ]) {
      expect(page).toContain(`](${link})`);
      expect(existsSync(fileURLToPath(new URL(link, pageUrl)))).toBe(true);
    }
    expect(page).toMatch(/core CI checks the canonical declaration/i);
    expect(page).toMatch(/fenced example.*outside.*inventory/i);
    expect(page).toMatch(/original-spec verification and runtime acceptance.*separate evidence/i);
  });

  it('requires both low risk and optional status for fusion and links the eligibility check', () => {
    expect(page).toMatch(/only on low-risk changes where it is optional/i);
    expect(page).toContain('](specialist-eligibility.md)');
    expect(existsSync(fileURLToPath(new URL('specialist-eligibility.md', pageUrl)))).toBe(true);
    expect(page).toMatch(/runtime enforcement.*separate/i);
  });
});
