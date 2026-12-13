import { expect, it } from 'vitest';
import { AGENT_CATALOG } from '../src/index.js';

it('preserves each specialist number-to-key mapping', () => {
  // Changing this baseline is a deliberate change to the published catalog IDs.
  const keysByNumber = [
    'spec-trace',
    'arch-guard',
    'clean-code',
    'visual-guard',
    'journey-wise',
    'access-first',
    'frontend-forge',
    'api-shield',
    'data-guard',
    'threat-sentinel',
    'trust-keeper',
    'perf-lens',
    'scale-architect',
    'resilience-guard',
    'race-watch',
    'test-pilot',
    'platform-scout',
    'pipeline-guard',
    'infra-sentry',
    'signal-watch',
    'supply-shield',
    'data-steward',
    'doc-smith',
    'locale-guard',
    'policy-audit',
    'model-guard',
    'cost-wise',
    'release-guard',
    'recovery-guard',
    'ship-ready',
  ];
  const actual = AGENT_CATALOG.map(({ number, key }) => ({ number, key })).sort(
    (left, right) => left.number - right.number,
  );

  expect(actual).toEqual(keysByNumber.map((key, index) => ({ number: index + 1, key })));
});
