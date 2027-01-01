import { describe, expect, it } from 'vitest';
import {
  inspectHelmNetworkServiceAliasLoops,
  type RenderedService,
} from '../src/helm-network-service-alias-loops.js';

const clusterDomain = 'Mesh.Example.';
const fqdn = (name: string, namespace = 'blue') => `${name}.${namespace}.svc.mesh.example`;
const service = (
  name: string,
  externalName?: string,
  namespace = 'blue',
  documentIndex = 0,
): RenderedService => ({
  apiVersion: 'v1',
  kind: 'Service',
  namespace,
  name,
  templatePath: `templates/${namespace}/${name}.yaml`,
  documentIndex,
  ...(externalName === undefined ? {} : { type: 'ExternalName', externalName }),
});
const render = (renderRevision: string, services: readonly RenderedService[]) => ({
  chart: { name: 'shop', version: renderRevision === 'base' ? '1.0.0' : '1.1.0' },
  renderRevision,
  completeness: 'complete' as const,
  services,
});
const compare = (before: readonly RenderedService[], after: readonly RenderedService[]) =>
  inspectHelmNetworkServiceAliasLoops({
    clusterDomain,
    before: render('base', before),
    after: render('head', after),
  });
const self = service('api', 'API.BLUE.SVC.MESH.EXAMPLE.', 'blue', 4);

describe('offline Helm ExternalName alias loops', () => {
  it('reports a new self loop with normalized DNS and both render locations', () => {
    const prior = { ...service('api'), templatePath: 'templates/original.yaml' };
    expect(compare([prior], [self])).toEqual({
      schemaVersion: 'helm-network-service-alias-loops/v1',
      status: 'complete',
      clusterDomain: 'mesh.example',
      before: {
        chart: { name: 'shop', version: '1.0.0' },
        renderRevision: 'base',
        completeness: 'complete',
      },
      after: {
        chart: { name: 'shop', version: '1.1.0' },
        renderRevision: 'head',
        completeness: 'complete',
      },
      findings: [
        {
          code: 'service-alias-self-loop',
          witness: [
            {
              service: 'blue/api',
              target: 'blue/api',
              beforeSource: { templatePath: 'templates/original.yaml', documentIndex: 0 },
              afterSource: { templatePath: 'templates/blue/api.yaml', documentIndex: 4 },
            },
          ],
          incoming: [],
          evidenceLevel: 'static_tool',
        },
      ],
      diagnostics: [],
      evidenceCeiling: 'static_tool',
    });
  });

  it('keeps the directed cross-namespace witness separate from converging incoming chains', () => {
    const services = [
      service('entry', fqdn('api', 'green')),
      service('api', fqdn('api', 'green')),
      service('api', fqdn('store'), 'green'),
      service('store', fqdn('api')),
      service('a', fqdn('entry')),
      service('b', fqdn('entry')),
      service('z', fqdn('z')),
    ];
    const result = compare([], services);
    expect(compare([], [...services].reverse())).toEqual(result);
    expect(result.findings.map((f) => f.code)).toEqual([
      'service-alias-cycle',
      'service-alias-self-loop',
    ]);
    const cycle = result.findings[0]!;
    expect(cycle.witness.map((e) => [e.service, e.target])).toEqual([
      ['blue/api', 'green/api'],
      ['green/api', 'blue/store'],
      ['blue/store', 'blue/api'],
    ]);
    expect(cycle.incoming.map((e) => [e.service, e.target])).toEqual([
      ['blue/a', 'blue/entry'],
      ['blue/b', 'blue/entry'],
      ['blue/entry', 'green/api'],
    ]);
    expect(cycle.incoming[2]).toEqual({
      service: 'blue/entry',
      target: 'green/api',
      afterSource: { templatePath: 'templates/blue/entry.yaml', documentIndex: 0 },
    });
  });

  it('ignores old loops despite moves, DNS spelling changes, added aliases and document shifts', () => {
    const a = service('a', fqdn('b'));
    const b = service('b', fqdn('a'));
    const moved = { ...a, templatePath: 'templates/new.yaml', documentIndex: 7 };
    const result = compare(
      [self, a, b],
      [b, moved, service('api', fqdn('api')), service('c', fqdn('b'))],
    );
    expect(result.findings).toEqual([]);
    expect(compare([a, b], [a, service('b')]).findings).toEqual([]);
  });

  it('compares directed edges even if every member was already in a cycle', () => {
    const cycle = ['a', 'b', 'c'].map((name, i) => service(name, fqdn(['b', 'c', 'a'][i]!)));
    const reversed = ['a', 'b', 'c'].map((name, i) => service(name, fqdn(['c', 'a', 'b'][i]!)));
    expect(compare(cycle, reversed).findings[0]?.witness.map((e) => e.service)).toEqual([
      'blue/a',
      'blue/c',
      'blue/b',
    ]);
    expect(compare([self], [service('api', fqdn('api', 'green'), 'green')]).findings).toHaveLength(
      1,
    );
  });

  it('follows only exact, unique inventory targets in the given domain', () => {
    const services = [
      service('a', 'a'),
      service('b', 'b.blue'),
      service('c', 'c.blue.svc'),
      service('d', 'd.blue.svc.cluster.local'),
      service('e', 'e.blue.svc.mesh.example.other'),
      service('f', 'extra.f.blue.svc.mesh.example'),
      service('g', fqdn('missing')),
      service('h', fqdn('regular')),
      service('regular'),
      service('a', fqdn('a'), 'green'),
      { ...service('i', fqdn('i')), type: 'ClusterIP' as const },
    ];
    const result = compare([], services);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'short-name',
      'short-name',
      'short-name',
      'outside-domain',
      'outside-domain',
      'unsupported-name',
      'missing-target',
    ]);
    expect(result.diagnostics.every((d) => d.evidenceLevel === 'static_tool')).toBe(true);
    expect(compare([], [...services].reverse())).toEqual(result);
  });

  it('does not supply a default namespace or copy untrusted fields and outside hostnames', () => {
    const absent = {
      name: 'api',
      apiVersion: 'v1',
      kind: 'Service',
      type: 'ExternalName',
      externalName: fqdn('api', 'default'),
      templatePath: 'templates/x.yaml',
      documentIndex: 1,
    } as const;
    const outside = { ...service('other', 'unrelated.vendor.example'), body: 'untrusted' };
    const result = compare([], [outside, absent, service('client', fqdn('api', 'default'))]);
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'missing-namespace',
      'missing-target',
      'outside-domain',
    ]);
    expect(result.findings).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/vendor|untrusted/);
  });

  it('isolates duplicate identities on either side and preserves unrelated findings', () => {
    const duplicate = service('api');
    const other = service('other', fqdn('other'));
    const services = [self, duplicate, service('in', fqdn('api')), other];
    const result = compare([], services);
    expect(result.findings.map((f) => f.witness[0]?.service)).toEqual(['blue/other']);
    expect(result.diagnostics).toMatchObject([
      {
        code: 'duplicate-service',
        side: 'after',
        sources: [{ documentIndex: 0 }, { documentIndex: 4 }],
      },
      { code: 'ambiguous-target', side: 'after' },
    ]);
    expect(compare([], [...services].reverse())).toEqual(result);
    const prior = compare([duplicate, self], [self, other]);
    expect(prior.findings.map((f) => f.witness[0]?.service)).toEqual(['blue/other']);
    expect(prior.diagnostics).toMatchObject([{ code: 'duplicate-service', side: 'before' }]);
  });

  it('can prove a new cycle through a new member despite an ambiguous prior neighbor', () => {
    const a = service('a', fqdn('b'));
    const b = service('b', fqdn('a'));
    const duplicate = service('a', fqdn('a'), 'blue', 1);
    expect(compare([a, duplicate, b], [a, b]).findings).toEqual([]);
    const result = compare([a, duplicate], [a, b]);
    expect(result.findings[0]?.witness.map((e) => e.service)).toEqual(['blue/a', 'blue/b']);
    expect(result.findings[0]?.witness[0]).not.toHaveProperty('beforeSource');
  });

  it('reports just the loop created by a retarget, alongside an unchanged loop', () => {
    const a = service('a', fqdn('b'));
    const b = service('b', fqdn('api'));
    const changed = { ...service('b', fqdn('a')), documentIndex: 3 };
    const result = compare([self, a, b], [self, a, changed]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.witness).toMatchObject([
      { service: 'blue/a', target: 'blue/b' },
      {
        service: 'blue/b',
        target: 'blue/a',
        beforeTarget: 'blue/api',
        beforeSource: { documentIndex: 0 },
        afterSource: { documentIndex: 3 },
      },
    ]);
  });

  it.each(['failed', 'incomplete'] as const)(
    'withholds claims when either render is %s',
    (completeness) => {
      for (const side of ['before', 'after'] as const) {
        const input = { clusterDomain, before: render('base', []), after: render('head', [self]) };
        const result = inspectHelmNetworkServiceAliasLoops({
          ...input,
          [side]: { ...input[side], completeness },
        });
        expect(result).toMatchObject({
          status: 'inconclusive',
          findings: [],
          [side]: { completeness },
          diagnostics: [{ code: 'render-unavailable', evidenceLevel: 'static_tool' }],
        });
      }
    },
  );

  it.each([
    '',
    '.',
    'mesh..example',
    'mesh.example..',
    '-bad',
    'x'.repeat(64),
    '*.example',
    'K.test',
  ])('rejects invalid cluster domain %s', (domain) => {
    expect(() =>
      inspectHelmNetworkServiceAliasLoops({
        clusterDomain: domain,
        before: render('base', []),
        after: render('head', [self]),
      }),
    ).toThrow('invalid normalized input');
  });

  it('rejects malformed or oversized data including repeated coordinates and mismatched charts', () => {
    for (const services of [
      [self, self],
      [{ ...self, templatePath: 'templates/../other.yaml' }],
      [{ ...self, documentIndex: -1 }],
      [{ ...self, externalName: 'api.blue.svc.mesh.example..' }],
      [{ ...self, externalName: 'a.'.repeat(128) }],
      [{ ...self, namespace: 'blue.green' }],
      Array.from({ length: 10_001 }, (_, documentIndex) => ({ ...self, documentIndex })),
    ])
      expect(() => compare([], services)).toThrow('invalid normalized input');
    const after = render('head', [self]);
    expect(() =>
      inspectHelmNetworkServiceAliasLoops({
        clusterDomain,
        before: render('base', []),
        after: { ...after, chart: { ...after.chart, name: 'different' } },
      }),
    ).toThrow('invalid normalized input');
  });

  it('handles a 10,000 Service chain without recursion or repeating the shared path', () => {
    const services = Array.from({ length: 10_000 }, (_, i) =>
      service(`s${i}`, fqdn(`s${Math.min(i + 1, 9999)}`)),
    );
    const result = compare([], services);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.witness).toHaveLength(1);
    expect(result.findings[0]?.incoming).toHaveLength(9999);
  });
});
