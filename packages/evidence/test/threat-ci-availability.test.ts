import { describe, expect, it } from 'vitest';
import { ingestHeadScanningAlerts, type AlertPage } from '../src/head-scanning-alerts.js';
import { projectThreatCiAvailability } from '../src/threat-ci-availability.js';

const scope = { installationId: 12, repositoryId: 34, headSha: 'a'.repeat(40) };
const permission = { ...scope, security: 'read' as const };
const alert = {
  ...scope,
  alertNumber: 8,
  toolId: 'codeql',
  ruleId: 'synthetic-rule',
  message: 'RAW SYNTHETIC REPORT TEXT MUST NOT APPEAR',
  severity: 'warning' as const,
  path: 'src/example.ts',
  startLine: 4,
  endLine: 4,
};
const page = (alerts: readonly (typeof alert)[], next: string | null = null): AlertPage => ({
  ...scope,
  alerts,
  next,
});
const provenance = (toolId: string) => ({
  toolName: toolId,
  toolVersion: '1.0.0',
  tier: 1 as const,
});
const ingest = (pages: readonly AlertPage[], grant: typeof permission | null = permission) => {
  let index = 0;
  return ingestHeadScanningAlerts({
    scope,
    permission: grant,
    source: { read: async () => pages[index++]! },
    toolProvenance: provenance,
  });
};

describe('ThreatSentinel CI availability', () => {
  it('confirms absence only for a complete empty snapshot and aligns both messages', async () => {
    const result = await projectThreatCiAvailability(scope, await ingest([page([])]));
    expect(result).toEqual({
      availability: 'confirmed_absence',
      card: 'No ThreatSentinel CI observations are available.',
      summary: 'No ThreatSentinel CI observations are available.',
    });
  });

  it('reports unknown when permission is denied or pagination is incomplete', async () => {
    const denied = await ingest([page([])], null);
    const incomplete = await ingest([page([alert], 'more'), page([alert], 'more')]);
    for (const snapshot of [denied, incomplete]) {
      const result = projectThreatCiAvailability(scope, snapshot);
      expect(result.availability).toBe('unknown');
      expect(result.card).toBe(result.summary);
      expect(result.card).toContain('unknown');
    }
  });

  it('ignores unrelated tools and recognizes normalized CodeQL and ZAP observations', async () => {
    const unrelated = await ingest([page([{ ...alert, toolId: 'other-tool' }])]);
    expect(projectThreatCiAvailability(scope, unrelated).availability).toBe('confirmed_absence');

    for (const toolId of ['codeql', 'owasp-zap']) {
      const snapshot = await ingest([page([{ ...alert, toolId }])]);
      const result = projectThreatCiAvailability(scope, snapshot);
      expect(result.availability).toBe('available');
      expect(result.card).toBe(result.summary);
      expect(result.card).not.toContain(alert.message);
    }
  });

  it('rejects a snapshot bound to a stale head before reading its records', async () => {
    const snapshot = await ingest([page([alert])]);
    if (snapshot.status !== 'complete') throw new Error('expected complete synthetic snapshot');
    expect(() =>
      projectThreatCiAvailability(scope, {
        ...snapshot,
        scope: { ...scope, headSha: 'b'.repeat(40) },
      }),
    ).toThrow();
  });
});
