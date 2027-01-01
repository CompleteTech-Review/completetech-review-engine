import { describe, expect, it } from 'vitest';
import { compareHelmStatefulSelectorImmutability as compare } from '../src/helm-stateful-selector-immutability.js';
import type { ManifestResource } from '../src/manifest-validation-evidence.js';

const identity = { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'db', namespace: 'blue' };
const original = { matchLabels: { app: 'db' } };
const proposed = { matchLabels: { app: 'storage' } };
const renderContext = { before: 'prod', after: 'prod' };
const document = (selector: unknown, documentIndex = 0) => ({
  ...identity,
  documentIndex,
  selector,
});
type Document = ManifestResource & { selector?: unknown; templateLabels?: Record<string, string> };

function render(renderRevision: string, documents: Document[], path = 'templates/db.yaml') {
  const chart = { name: 'shop', version: renderRevision === 'base' ? '1.0' : '2.0' };
  return {
    chart,
    renderRevision,
    completeness: 'complete' as const,
    templates: [{ path, documents }],
    validation: { chart, renderRevision, report: [] },
  };
}

const pair = (before: unknown = original, after: unknown = proposed) => ({
  before: render('base', [document(before)]),
  after: render('head', [document(after)]),
  renderContext,
});
const expressions = (...requirements: unknown[]) => ({ matchExpressions: requirements });
const zone = { key: 'zone', operator: 'In', values: ['east', 'west'] };
const dedicated = { key: 'dedicated', operator: 'Exists' };

describe('Helm StatefulSet selector immutability', () => {
  it('locates a selector edit even when both pod templates still match', () => {
    const result = compare({
      before: render('base', [{ ...document(original), templateLabels: original.matchLabels }]),
      after: render(
        'head',
        [{ ...document(proposed, 3), templateLabels: proposed.matchLabels }],
        'templates/data.yaml',
      ),
      renderContext,
    });
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'statefulset-selector-changed',
        resource: identity,
        changedKeys: ['app'],
        source: {
          before: { templatePath: 'templates/db.yaml', documentIndex: 0 },
          after: { templatePath: 'templates/data.yaml', documentIndex: 3 },
        },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('storage');
  });

  it('ignores pod label edits, selector map order, and other kinds', () => {
    const side = (revision: string, matchLabels: Record<string, string>) =>
      render(revision, [
        { ...document({ matchLabels }), templateLabels: { app: revision } },
        { ...document({ matchLabels: { app: revision } }, 1), kind: 'Deployment' },
        { ...document({ app: revision }, 2), kind: 'Service', apiVersion: 'v1' },
        { ...document({ matchLabels: { app: revision } }, 3), apiVersion: 'other/v1' },
      ]);
    expect(
      compare({
        before: side('base', { app: 'db', tier: 'data' }),
        after: side('head', { tier: 'data', app: 'db' }),
        renderContext,
      }),
    ).toMatchObject({ findings: [], diagnostics: [] });
  });

  it('compares requirements in any order, including repeated keys and value sets', () => {
    const exclusion = { key: 'zone', operator: 'NotIn', values: ['north', 'south'] };
    const absent = { key: 'legacy', operator: 'DoesNotExist', values: [] };
    const input = pair(
      expressions(zone, exclusion, dedicated, absent),
      expressions(
        { ...dedicated, values: [] },
        { ...exclusion, values: ['south', 'north'] },
        absent,
        { ...zone, values: ['west', 'east', 'west'] },
      ),
    );
    const prior = structuredClone(input);
    expect(compare(input)).toMatchObject({ findings: [], diagnostics: [] });
    expect(input).toEqual(prior);
  });

  it.each([
    [original, { matchLabels: { component: 'db' } }, ['app', 'component']],
    [expressions(zone), expressions({ ...zone, operator: 'NotIn' }), ['zone']],
    [expressions(zone), expressions({ ...zone, values: ['east'] }), ['zone']],
    [
      expressions(dedicated),
      expressions({ ...dedicated, operator: 'DoesNotExist' }),
      ['dedicated'],
    ],
    [expressions(zone), expressions({ ...zone, key: 'region' }), ['region', 'zone']],
    [original, expressions({ key: 'app', operator: 'In', values: ['db'] }), ['app']],
    [
      { ...original, ...expressions(zone) },
      { ...proposed, ...expressions(dedicated) },
      ['app', 'dedicated', 'zone'],
    ],
  ] as const)(
    'identifies the structurally changed keys for case %#',
    (before, after, changedKeys) => {
      expect(compare(pair(before, after)).findings).toMatchObject([{ changedKeys }]);
    },
  );

  it('does not pair a recreation, a namespace move or an implicit namespace with default', () => {
    const implicit = {
      apiVersion: 'apps/v1',
      kind: 'StatefulSet',
      name: 'cache',
      documentIndex: 2,
    };
    expect(
      compare({
        before: render('base', [
          document(original),
          { ...document(original, 1), name: 'queue' },
          { ...implicit, selector: original },
        ]),
        after: render('head', [
          { ...document(proposed), name: 'new-db' },
          { ...document(proposed, 1), name: 'queue', namespace: 'red' },
          { ...implicit, namespace: 'default', selector: proposed },
        ]),
        renderContext,
      }),
    ).toMatchObject({ findings: [], diagnostics: [] });
  });

  it.each(['before', 'after'] as const)(
    'isolates duplicate identities on the %s side and sorts locations',
    (side) => {
      const input = pair();
      for (const name of ['zulu', 'alpha']) {
        input.before.templates[0]!.documents.push({
          ...document(original, name === 'zulu' ? 1 : 2),
          name,
        });
        input.after.templates[0]!.documents.push({
          ...document(proposed, name === 'zulu' ? 1 : 2),
          name,
        });
      }
      input[side].templates.push({
        path: 'templates/copy.yaml',
        documents: [document(proposed, 10), document(original, 3)],
      });
      const result = compare(input);
      expect(result.diagnostics).toEqual([
        {
          code: 'ambiguous-statefulset',
          side,
          resource: identity,
          sources: [
            { templatePath: 'templates/copy.yaml', documentIndex: 3 },
            { templatePath: 'templates/copy.yaml', documentIndex: 10 },
            { templatePath: 'templates/db.yaml', documentIndex: 0 },
          ],
          evidenceLevel: 'static_tool',
        },
      ]);
      expect(result.findings.map((f) => f.resource.name)).toEqual(['alpha', 'zulu']);
      input[side].templates.reverse();
      for (const template of input[side].templates) template.documents.reverse();
      expect(compare(input)).toEqual(result);
    },
  );

  it('keeps same-named resources in separate namespaces even when document indexes swap', () => {
    const red = { ...document(proposed), namespace: 'red' };
    const result = compare({
      before: render('base', [document(original), { ...red, documentIndex: 1 }]),
      after: render('head', [red, document(proposed, 1)]),
      renderContext,
    });
    expect(result.findings).toMatchObject([
      { resource: identity, source: { after: { documentIndex: 1 } } },
    ]);
  });

  it.each([
    null,
    {},
    [],
    { matchLabels: {} },
    { matchLabels: { app: 7 } },
    { ...original, matchFields: [] },
    { ...original, matchExpressions: {} },
    expressions(null),
    expressions({ ...zone, extra: true }),
    expressions({ ...zone, values: [] }),
    expressions({ ...zone, values: [1] }),
    expressions({ ...dedicated, values: ['x'] }),
    { ...proposed, ...expressions({ key: 'weight', operator: 'Gt', values: ['5'] }) },
  ])('leaves unsupported selector %# unassessed on either side', (selector) => {
    for (const side of ['before', 'after'] as const) {
      const result = compare({ ...pair(), [side]: render(side, [document(selector)]) });
      expect(result.findings).toEqual([]);
      expect(result.diagnostics).toMatchObject([
        {
          code: 'unsupported-selector',
          side,
          resource: identity,
          evidenceLevel: 'static_tool',
        },
      ]);
    }
  });

  it('reports missing selectors without exposing arbitrary document content', () => {
    const missing = { ...identity, documentIndex: 0, body: 'unrelated-content' };
    const result = compare({ ...pair(), before: render('base', [missing]) });
    expect(result).toMatchObject({
      findings: [],
      diagnostics: [{ code: 'unsupported-selector', side: 'before' }],
    });
    expect(JSON.stringify(result)).not.toContain(missing.body);
  });

  it('requires two complete renders in the same context', () => {
    const input = pair();
    for (const side of ['before', 'after'] as const) {
      for (const completeness of ['incomplete', 'failed'] as const) {
        expect(compare({ ...input, [side]: { ...input[side], completeness } })).toMatchObject({
          findings: [],
          diagnostics: [{ code: 'render-unavailable', evidenceLevel: 'static_tool' }],
        });
      }
    }
    expect(compare({ ...input, renderContext: { before: 'prod', after: 'dev' } })).toMatchObject({
      findings: [],
      diagnostics: [{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }],
    });
  });

  it('enforces inventory binding, unique coordinates, paths and chart names', () => {
    const { after } = pair();
    const chart = { ...after.chart, name: 'other' };
    for (const invalid of [
      { ...after, renderRevision: 'unbound' },
      { ...after, chart, validation: { ...after.validation, chart } },
      render('head', [document(original), document(proposed)]),
      render('head', [document(original)], '../unsafe.yaml'),
    ])
      expect(() => compare({ ...pair(), after: invalid })).toThrow('invalid normalized input');
  });

  it('ignores selectors on unrelated additions before consuming the comparison budget', () => {
    const input = pair();
    const extra = expressions({ ...zone, values: Array<string>(10001).fill('west') });
    input.after.templates[0]!.documents.push({ ...document(extra, 1), name: 'added' });
    expect(compare(input).findings).toMatchObject([{ resource: identity }]);
  });

  it('preserves validation diagnostics separately from selector evidence', () => {
    const { before } = pair();
    const report = [
      { ...identity, documentIndex: 3, path: 'templates/missing.yaml', status: 'invalid' as const },
    ];
    const result = compare({
      ...pair(),
      before: { ...before, validation: { ...before.validation, report } },
    });
    expect(result.validationDiagnostics).toMatchObject({
      before: [{ code: 'unmatched-result' }],
      after: [],
    });
    expect(result.findings).toHaveLength(1);
  });

  it('bounds selector work across a render, including duplicate values', () => {
    const values = Array<string>(5001).fill('east');
    const selector = expressions({ ...zone, values });
    const after = render('head', [
      document(selector),
      { ...document(selector, 1), name: 'second' },
    ]);
    const before = render('base', [
      document(original),
      { ...document(original, 1), name: 'second' },
    ]);
    expect(() => compare({ before, after, renderContext })).toThrow('invalid normalized input');
    expect(() => compare(pair(original, expressions(...Array(10001).fill(dedicated))))).toThrow(
      'invalid normalized input',
    );
  });
});
