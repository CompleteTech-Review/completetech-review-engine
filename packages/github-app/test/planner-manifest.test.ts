import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('development planner App manifest', () => {
  it('pins the registered permissions and disables webhook subscriptions', () => {
    const manifest: unknown = JSON.parse(
      readFileSync(new URL('../planner-app.manifest.json', import.meta.url), 'utf8'),
    );
    expect(manifest).toEqual({
      default_permissions: { metadata: 'read', issues: 'write' },
      default_events: [],
      hook_attributes: { active: false },
    });
  });
});
