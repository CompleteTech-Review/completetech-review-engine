import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const manifestUrl = new URL('../review-app-manifest.json', import.meta.url);

describe('development review app manifest', () => {
  it('pins the registered permissions, disables the webhook and subscribes to no events', () => {
    const manifest: unknown = JSON.parse(readFileSync(manifestUrl, 'utf8'));
    expect(manifest).toEqual({
      name: 'CompleteTech Review',
      url: 'https://github.com/CompleteTech-Review/completetech-review-engine',
      public: false,
      hook_attributes: { active: false },
      default_permissions: {
        metadata: 'read',
        contents: 'read',
        pull_requests: 'read',
        checks: 'write',
      },
      default_events: [],
    });
  });
});
