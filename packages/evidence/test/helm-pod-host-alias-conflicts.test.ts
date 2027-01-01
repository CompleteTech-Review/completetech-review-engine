import { describe, expect, it } from 'vitest';
import { findHelmPodHostAliasConflicts } from '../src/helm-pod-host-alias-conflicts.js';

const chart = { name: 'shop', version: '1.0.0' };
const pod = (name: string, namespace: string, hostAliases: unknown) => ({
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  metadata: { name, namespace },
  spec: { template: { spec: { hostAliases } } },
});
const render = (
  revision: string,
  docs: unknown[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) => ({
  chart,
  renderRevision: revision,
  completeness,
  templates: [{ path: 'templates/pods.yaml', documents: docs }],
});
const compare = (
  base: unknown[],
  head: unknown[],
  opts: {
    baseCompleteness?: 'complete' | 'incomplete' | 'failed';
    headCompleteness?: 'complete' | 'incomplete' | 'failed';
  } = {},
) =>
  findHelmPodHostAliasConflicts({
    base: render('base-1', base, opts.baseCompleteness),
    head: render('head-1', head, opts.headCompleteness),
  });

describe('Helm pod host alias conflicts', () => {
  it('reports a newly competing address with both contributing locations', () => {
    const result = compare(
      [pod('api', 'prod', [{ ip: '192.0.2.10', hostnames: ['db.example'] }])],
      [
        pod('api', 'prod', [
          { ip: '192.0.2.10', hostnames: ['db.example'] },
          { ip: '192.0.2.11', hostnames: ['db.example'] },
        ]),
      ],
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'competing-host-alias-addresses',
      hostname: 'db.example',
      addressFamily: 'ipv4',
      addresses: ['192.0.2.10', '192.0.2.11'],
      locations: [
        { resource: { name: 'api', namespace: 'prod' }, hostAliasIndex: 0, hostnameIndex: 0 },
        { resource: { name: 'api', namespace: 'prod' }, hostAliasIndex: 1, hostnameIndex: 0 },
      ],
    });
  });

  it('ignores duplicate identical entries, separates address families, and reports only new conflicts', () => {
    const same = { ip: '192.0.2.10', hostnames: ['db.example'] };
    const dual = { ip: '2001:db8::10', hostnames: ['db.example'] };
    expect(compare([], [pod('api', 'prod', [same, same, dual])]).findings).toEqual([]);
    expect(
      compare(
        [pod('api', 'prod', [same, { ip: '192.0.2.11', hostnames: ['db.example'] }])],
        [
          pod('api', 'prod', [
            same,
            { ip: '192.0.2.11', hostnames: ['db.example'] },
            { ip: '192.0.2.12', hostnames: ['db.example'] },
          ]),
        ],
      ).findings,
    ).toEqual([]);
  });

  it('keeps separate workloads and namespaces isolated and handles changed mappings', () => {
    const result = compare(
      [],
      [
        pod('api', 'one', [{ ip: '192.0.2.10', hostnames: ['db.example'] }]),
        pod('worker', 'one', [{ ip: '192.0.2.11', hostnames: ['db.example'] }]),
        pod('api', 'two', [
          { ip: '192.0.2.12', hostnames: ['db.example'] },
          { ip: '192.0.2.13', hostnames: ['db.example'] },
        ]),
      ],
    );
    expect(result.findings.map((finding) => finding.resource.namespace)).toEqual(['two']);
    expect(
      compare(
        [pod('api', 'one', [{ ip: '192.0.2.10', hostnames: ['db.example'] }])],
        [pod('api', 'one', [{ ip: '192.0.2.11', hostnames: ['db.example'] }])],
      ).findings,
    ).toEqual([]);
  });

  it('is stable across reordered aliases and hostnames', () => {
    const a = pod('api', 'prod', [
      { ip: '192.0.2.10', hostnames: ['a.example', 'b.example'] },
      { ip: '192.0.2.11', hostnames: ['a.example'] },
    ]);
    const b = pod('api', 'prod', [
      { ip: '192.0.2.11', hostnames: ['a.example'] },
      { ip: '192.0.2.10', hostnames: ['b.example', 'a.example'] },
    ]);
    expect(compare([a], [b]).findings).toEqual([]);
    expect(compare([], [b]).findings[0]?.addresses).toEqual(['192.0.2.10', '192.0.2.11']);
  });

  it('marks unresolved template values inconclusive and caps incomplete inventories', () => {
    const result = compare(
      [],
      [pod('api', 'prod', [{ ip: '{{ .Values.ip }}', hostnames: ['{{ .Values.host }}'] }])],
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      'unresolved-host-alias-value',
    ]);
    const incomplete = compare([], [pod('api', 'prod', [])], { headCompleteness: 'incomplete' });
    expect(incomplete.findings).toEqual([]);
    expect(incomplete.diagnostics).toEqual([
      { code: 'render-incomplete', evidenceLevel: 'static_tool' },
    ]);
  });
});
