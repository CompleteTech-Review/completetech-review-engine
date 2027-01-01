import { describe, expect, it } from 'vitest';
import {
  findHelmServicePortNameContinuity,
  type HelmServicePortNameRevision,
} from '../src/helm-service-port-name-continuity.js';

const service = (
  ports: readonly { name?: string; port: number; protocol?: 'TCP' | 'UDP' | 'SCTP' }[],
  documentIndex = 0,
  namespace?: string,
) => ({
  documentIndex,
  apiVersion: 'v1',
  kind: 'Service' as const,
  name: 'api',
  ...(namespace ? { namespace } : {}),
  ports,
});
const revision = (
  documents: ReturnType<typeof service>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
  path = 'templates/api.yaml',
): HelmServicePortNameRevision => ({ completeness, templates: [{ path, documents }] });
const compare = (before: HelmServicePortNameRevision, after: HelmServicePortNameRevision) =>
  findHelmServicePortNameContinuity({ before, after });

describe('Helm Service port name continuity', () => {
  it('detects a renamed port and includes both source coordinates', () => {
    expect(
      compare(
        revision([service([{ name: 'http', port: 80 }])], 'complete', 'before.yaml'),
        revision([service([{ name: 'web', port: 80 }])], 'complete', 'after.yaml'),
      ).findings,
    ).toEqual([
      expect.objectContaining({
        port: 80,
        beforeName: 'http',
        afterName: 'web',
        beforeNameAvailability: 'removed',
        beforeSource: { templatePath: 'before.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'after.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      }),
    ]);
  });
  it('handles reorder and targetPort-only changes through the service-facing port identity', () => {
    const before = revision([
      service([
        { name: 'http', port: 80 },
        { name: 'metrics', port: 9090 },
      ]),
    ]);
    const after = revision([
      service([
        { name: 'metrics', port: 9090 },
        { name: 'http', port: 80 },
      ]),
    ]);
    expect(compare(before, after).findings).toEqual([]);
  });
  it('tracks moved names across the full inventory and reports swaps as available', () => {
    const result = compare(
      revision([
        service([
          { name: 'http', port: 80 },
          { name: 'admin', port: 81 },
        ]),
      ]),
      revision([
        service([
          { name: 'admin', port: 80 },
          { name: 'http', port: 81 },
        ]),
      ]),
    );
    expect(result.findings).toHaveLength(2);
    expect(result.findings.map((finding) => finding.beforeNameAvailability)).toEqual([
      'still-available',
      'still-available',
    ]);
  });
  it('reports a transition to unnamed and distinguishes an already unnamed port', () => {
    const result = compare(
      revision([service([{ name: 'http', port: 80 }, { port: 81 }])]),
      revision([service([{ port: 80 }, { port: 81 }])]),
    );
    expect(result.findings).toEqual([
      expect.objectContaining({ beforeName: 'http', beforeNameAvailability: 'removed' }),
    ]);
  });
  it('matches only within Service namespace and protocol', () => {
    const before = revision([service([{ name: 'http', port: 80, protocol: 'TCP' }], 0, 'blue')]);
    const after = revision([
      service([{ name: 'web', port: 80, protocol: 'UDP' }], 0, 'blue'),
      service([{ name: 'web', port: 80, protocol: 'TCP' }], 1, 'green'),
    ]);
    expect(compare(before, after).findings).toEqual([]);
  });
  it('uses documented TCP default equivalently to explicit TCP', () => {
    expect(
      compare(
        revision([service([{ name: 'http', port: 80 }])]),
        revision([service([{ name: 'web', port: 80, protocol: 'TCP' }])]),
      ).findings,
    ).toHaveLength(1);
  });
  it('rejects duplicate identities and duplicate service-facing port/protocol matches', () => {
    expect(() =>
      compare(
        revision([
          service([
            { name: 'a', port: 80 },
            { name: 'b', port: 80 },
          ]),
        ]),
        revision([]),
      ),
    ).toThrow('invalid normalized input');
    expect(() => compare(revision([service([]), service([], 1)]), revision([]))).toThrow(
      'invalid normalized input',
    );
  });
  it('suppresses findings for partial renders', () => {
    const result = compare(
      revision([service([{ name: 'http', port: 80 }])], 'incomplete'),
      revision([service([{ name: 'web', port: 80 }])]),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics[0]?.code).toBe('render-unavailable');
  });
  it('sorts findings deterministically', () => {
    const result = compare(
      revision([
        service([
          { name: 'b', port: 81 },
          { name: 'a', port: 80 },
        ]),
      ]),
      revision([
        service([
          { name: 'x', port: 81 },
          { name: 'y', port: 80 },
        ]),
      ]),
    );
    expect(result.findings.map((finding) => finding.port)).toEqual([80, 81]);
  });
});
