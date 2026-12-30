import { describe, expect, it } from 'vitest';
import { reviewHelmServicePortNameConflicts } from '../src/helm-service-port-name-conflicts.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const service = (documentIndex: number, name: string, apiVersion = 'v1') => ({
  documentIndex,
  apiVersion,
  kind: 'Service',
  name,
});
const inventory = (
  documents: ReturnType<typeof service>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: 'render-one',
    completeness,
    templates: [{ path: 'templates/services.yaml', documents }],
    validation: { chart, renderRevision: 'render-one', report: [] },
  });
const declaration = (
  documentIndex: number,
  ports: { name?: string }[],
  templatePath = 'templates/services.yaml',
) => ({
  templatePath,
  documentIndex,
  ports,
});
const review = (
  documents: ReturnType<typeof service>[],
  declarations: ReturnType<typeof declaration>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  reviewHelmServicePortNameConflicts({
    inventory: inventory(documents, completeness),
    effectiveNamespace: 'demo',
    services: declarations,
  });

describe('Helm Service port name conflicts', () => {
  it('reports duplicate explicit names across protocols with source and port positions', () => {
    const result = review(
      [service(3, 'api')],
      [declaration(3, [{ name: 'web' }, { name: 'web' }])],
    );
    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'duplicate-port-name',
        service: { name: 'api', namespace: 'demo' },
        templatePath: 'templates/services.yaml',
        documentIndex: 3,
        portPositions: [0, 1],
        evidenceLevel: 'static_tool',
      }),
    ]);
  });

  it('accepts distinct names, one unnamed port, and name reuse across Services', () => {
    const result = review(
      [service(0, 'one'), service(1, 'two')],
      [declaration(0, [{ name: 'http' }, { name: 'metrics' }]), declaration(1, [{}])],
    );
    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
  });

  it('reports every unnamed port when a Service has multiple ports', () => {
    const result = review([service(0, 'api')], [declaration(0, [{}, { name: 'secure' }, {}])]);
    expect(result.findings).toEqual([
      expect.objectContaining({ code: 'missing-port-name', portPositions: [0, 2] }),
    ]);
  });

  it('keeps external, incomplete and unsupported declarations distinguishable from clean results', () => {
    const external = review(
      [],
      [{ ...declaration(0, [{ name: 'web' }]), origin: 'external' } as never],
    );
    expect(external.status).toBe('inconclusive');
    expect(external.diagnostics[0]?.code).toBe('external-service');

    const incomplete = review([service(0, 'api')], [declaration(0, [{}, {}])], 'incomplete');
    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.diagnostics[0]?.code).toBe('render-unavailable');

    const unsupported = review(
      [service(0, 'api', 'custom.example/v1')],
      [declaration(0, [{}, {}])],
    );
    expect(unsupported.status).toBe('inconclusive');
    expect(unsupported.diagnostics[0]?.code).toBe('unsupported-resource-version');
  });

  it('rejects duplicate service declarations and invalid port identities', () => {
    const documents = [service(0, 'api')];
    expect(() => review(documents, [declaration(0, [{}]), declaration(0, [{}])])).toThrow(
      'invalid normalized input',
    );
    expect(() => review(documents, [declaration(0, [{ name: 'x' }, { name: 'x' }])])).not.toThrow();
    expect(() => review(documents, [declaration(0, [{ name: '' }])])).toThrow(
      'invalid normalized input',
    );
  });
});
