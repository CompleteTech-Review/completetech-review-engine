import { describe, expect, it } from 'vitest';
import { AGENT_CATALOG } from '../src/agent-catalog.js';
import routes from './fixtures/dependency-bot-routing.json' with { type: 'json' };

describe('dependency bot route fixture', () => {
  const catalogNames = new Map(AGENT_CATALOG.map(({ key, name }) => [key, name]));

  it.each(['Dependabot', 'Renovate'] as const)(
    'resolves the two documented catalog keys and names for %s',
    (bot) => {
      const agents = [...routes[bot]].sort().map((key) => ({
        key,
        name: catalogNames.get(key),
      }));

      expect(agents).toEqual([
        { key: 'release-guard', name: 'ReleaseGuard' },
        { key: 'supply-shield', name: 'SupplyShield' },
      ]);
    },
  );
});
