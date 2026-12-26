import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('development planner App manifest', () => {
  it('pins the recorded permissions and disables webhook subscriptions', () => {
    const manifest: unknown = JSON.parse(
      readFileSync(new URL('../planner-app.manifest.json', import.meta.url), 'utf8'),
    );
    expect(manifest).toEqual({
      default_permissions: { metadata: 'read', issues: 'write' },
      default_events: [],
      hook_attributes: { active: false },
    });
  });

  it('identifies development settings as unverified information from the brief', () => {
    const draft = readFileSync(
      new URL('../../../docs/marketplace/planner-permissions-draft.md', import.meta.url),
      'utf8',
    ).replace(/\s+/g, ' ');
    expect(draft).toMatch(/supplied brief .*App owner .*confirm/i);
    expect(draft).not.toMatch(/registered on 26 December 2026/i);
  });

  it('distinguishes automatic lifecycle deliveries from configurable subscriptions', () => {
    const draft = readFileSync(
      new URL('../../../docs/marketplace/planner-permissions-draft.md', import.meta.url),
      'utf8',
    ).replace(/\s+/g, ' ');
    expect(draft).toMatch(/inactive webhook prevents delivery/i);
    expect(draft).toMatch(
      /installation.*installation_repositories.*github_app_authorization.*automatically.*active webhook/i,
    );
    expect(draft).toMatch(/review.*handling.*automatic.*configurable/i);
  });
});
