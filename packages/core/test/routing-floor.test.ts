import { describe, expect, it } from 'vitest';
import { CHANGED_AREAS, classifyChangedAreas } from '../src/routing-areas.js';
import { ROUTING_FLOOR_TABLE_V1, RoutingFloorTableSchema } from '../src/routing-floor-table.js';
import { evaluateRoutingFloor, type RoutingFloorInput } from '../src/routing-floor.js';
import { buildRoutingDecision } from '../src/routing.js';

describe('routing floor v1 table', () => {
  const { rows } = ROUTING_FLOOR_TABLE_V1;

  it('pins a read-only row for each changed area', () => {
    expect(ROUTING_FLOOR_TABLE_V1.version).toBe('ctr-routing-floor-v1');
    expect(ROUTING_FLOOR_TABLE_V1.taxonomyVersion).toBe('ctr-areas-v1');
    expect(Object.keys(rows).sort()).toEqual([...CHANGED_AREAS].sort());
    expect(rows.documentation).toEqual(['doc-smith']);
    expect(Object.isFrozen(ROUTING_FLOOR_TABLE_V1)).toBe(true);
    expect(Object.isFrozen(rows)).toBe(true);
    expect(Object.values(rows).every(Object.isFrozen)).toBe(true);
  });

  it.each([
    ['a different table version', { version: 'ctr-routing-floor-v2' }],
    ['a different taxonomy version', { taxonomyVersion: 'ctr-areas-v2' }],
    ['an extra top-level field', { owner: 'copy desk' }],
    ['missing rows', { rows: { documentation: rows.documentation } }],
    ['an unknown area', { rows: { ...rows, formatting: rows.documentation } }],
    ['an empty row', { rows: { ...rows, documentation: [] } }],
    ['a duplicate catalog key', { rows: { ...rows, documentation: ['doc-smith', 'doc-smith'] } }],
    ['an unknown catalog key', { rows: { ...rows, documentation: ['handbook-editor'] } }],
  ])('rejects %s', (_name, override) => {
    expect(
      RoutingFloorTableSchema.safeParse({ ...ROUTING_FLOOR_TABLE_V1, ...override }).success,
    ).toBe(false);
  });
});

describe('evaluateRoutingFloor', () => {
  it('combines all matching sources in a stable order for Markdown formatting changes', () => {
    const paths = ['README.md', 'docs/locales/formatting.md'];
    const input = {
      classification: classifyChangedAreas(paths),
      context: { labels: ['copy-edit', 'handbook'], risk: 'low' },
      conditions: {
        'handbook-editor': { paths: ['docs/**'], labels: ['handbook'] },
        'handbook-illustrator': { paths: ['docs/diagrams/**'] },
      },
      policy: { mandatoryAgents: ['house-style', 'handbook-editor', 'doc-smith'] },
    } satisfies RoutingFloorInput;

    const result = evaluateRoutingFloor(input);
    expect(result).toEqual({
      tableVersion: 'ctr-routing-floor-v1',
      mandatoryAgents: ['doc-smith', 'handbook-editor', 'house-style', 'locale-guard'],
    });
    expect(
      evaluateRoutingFloor({
        ...input,
        classification: classifyChangedAreas([...paths.toReversed(), paths[0]!]),
        context: { ...input.context, labels: ['handbook', 'copy-edit', 'handbook'] },
        conditions: Object.fromEntries(Object.entries(input.conditions).reverse()),
        policy: { mandatoryAgents: [...input.policy.mandatoryAgents.toReversed(), 'house-style'] },
      }),
    ).toEqual(result);
  });

  it('keeps a table selection when the docs-only default makes its condition optional', () => {
    const paths = ['docs/security/handbook.md'];
    const input = {
      classification: classifyChangedAreas(paths),
      context: { risk: 'low' },
      conditions: { 'threat-sentinel': { paths: ['docs/**'] } },
      policy: { securityReviewerAgent: 'threat-sentinel', mandatoryAgents: [] },
    } satisfies RoutingFloorInput;

    expect(
      buildRoutingDecision(
        input.conditions,
        { ...input.context, changedPaths: paths },
        input.policy,
      ).optionalAgents,
    ).toEqual(['threat-sentinel']);
    expect(evaluateRoutingFloor(input).mandatoryAgents).toEqual([
      'doc-smith',
      'threat-sentinel',
      'trust-keeper',
    ]);
  });

  it('preserves all effective policy keys with a false or absent condition', () => {
    const input = {
      classification: classifyChangedAreas(['docs/formatting.md']),
      context: { risk: 'low' },
      conditions: {
        'copy-desk': { labels: ['copy-approved'] },
        'security-reviewer': { paths: ['docs/**'] },
      },
      policy: { mandatoryAgents: [] },
    } satisfies RoutingFloorInput;

    expect(evaluateRoutingFloor(input).mandatoryAgents).toEqual(['doc-smith']);
    expect(
      evaluateRoutingFloor({
        ...input,
        policy: { mandatoryAgents: ['manual-proofreader', 'security-reviewer', 'copy-desk'] },
      }).mandatoryAgents,
    ).toEqual(['copy-desk', 'doc-smith', 'manual-proofreader', 'security-reviewer']);
    expect(
      evaluateRoutingFloor({
        ...input,
        classification: classifyChangedAreas([]),
        policy: { mandatoryAgents: ['manual-proofreader'] },
      }).mandatoryAgents,
    ).toEqual(['manual-proofreader']);
  });

  it('rejects a classification with a missing area index entry', () => {
    const classification = classifyChangedAreas(['docs/formatting.md']);

    expect(() =>
      evaluateRoutingFloor({
        classification: { ...classification, areas: [] },
        context: { risk: 'low' },
        conditions: {},
        policy: { mandatoryAgents: [] },
      }),
    ).toThrow('area index must match the file areas');
  });
});
