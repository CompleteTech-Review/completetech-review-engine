import { describe, expect, it } from 'vitest';
import {
  MODEL_TEMPLATE_PARTIAL_CYCLE_VERSION,
  compareModelTemplatePartialCycles,
  type ModelTemplatePartialInclude,
  type ModelTemplatePartialNode,
  type ModelTemplatePartialSnapshot,
} from '../src/model-template-partial-cycle.js';

const loc = (file: string, line = 1, column = 1) => ({ file, line, column });

const inc = (
  targetId: string | null,
  kind: ModelTemplatePartialInclude['kind'] = 'unconditional',
  file = 'template.prompt',
  line = 1,
): ModelTemplatePartialInclude => ({
  targetId,
  kind,
  location: loc(file, line, 1),
});

const tpl = (
  id: string,
  includes: ModelTemplatePartialInclude[] = [],
  file = `${id}.prompt`,
): ModelTemplatePartialNode => ({
  id,
  location: loc(file, 1, 1),
  includes,
});

const snap = (
  templates: ModelTemplatePartialNode[],
  entryPoints: string[],
): ModelTemplatePartialSnapshot => ({
  templates,
  entryPoints,
});

describe('compareModelTemplatePartialCycles', () => {
  it('detects a newly reachable self include cycle', () => {
    const base = snap([tpl('entry', [inc('leaf')]), tpl('leaf')], ['entry']);
    const head = snap(
      [tpl('entry', [inc('leaf')]), tpl('leaf', [inc('leaf', 'unconditional', 'leaf.prompt', 4)])],
      ['entry'],
    );

    const result = compareModelTemplatePartialCycles(base, head);
    expect(result).toEqual({
      validatorVersion: MODEL_TEMPLATE_PARTIAL_CYCLE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      cycles: [
        {
          classification: 'new-cycle',
          reachable: true,
          closedPath: ['leaf', 'leaf'],
          members: ['leaf'],
          entryPath: ['entry', 'leaf'],
          locations: [loc('leaf.prompt', 4, 1)],
          evidenceLevel: 'model_inferred',
        },
      ],
      diagnostics: [],
    });
  });

  it('detects a newly reachable two-file loop with deterministic closed path', () => {
    const base = snap([tpl('entry', [inc('a')]), tpl('a', [inc('b')]), tpl('b')], ['entry']);
    const head = snap(
      [
        tpl('entry', [inc('a')]),
        tpl('a', [inc('b', 'unconditional', 'a.prompt', 3)]),
        tpl('b', [inc('a', 'unconditional', 'b.prompt', 5)]),
      ],
      ['entry'],
    );

    const result = compareModelTemplatePartialCycles(base, head);
    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.cycles).toEqual([
      {
        classification: 'new-cycle',
        reachable: true,
        closedPath: ['a', 'b', 'a'],
        members: ['a', 'b'],
        entryPath: ['entry', 'a'],
        locations: [loc('a.prompt', 3, 1), loc('b.prompt', 5, 1)],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('distinguishes an existing unreachable cycle exposed by a new entry edge from an already reachable cycle', () => {
    const base = snap(
      [
        tpl('entry', [inc('hotA')]),
        tpl('hotA', [inc('hotB', 'unconditional', 'hotA.prompt', 1)]),
        tpl('hotB', [inc('hotA', 'unconditional', 'hotB.prompt', 1)]),
        tpl('dormantA', [inc('dormantB', 'unconditional', 'dormantA.prompt', 2)]),
        tpl('dormantB', [inc('dormantA', 'unconditional', 'dormantB.prompt', 2)]),
      ],
      ['entry'],
    );
    const head = snap(
      [
        tpl('entry', [inc('hotA'), inc('dormantA', 'unconditional', 'entry.prompt', 7)]),
        tpl('hotA', [inc('hotB', 'unconditional', 'hotA.prompt', 1)]),
        tpl('hotB', [inc('hotA', 'unconditional', 'hotB.prompt', 1)]),
        tpl('dormantA', [inc('dormantB', 'unconditional', 'dormantA.prompt', 2)]),
        tpl('dormantB', [inc('dormantA', 'unconditional', 'dormantB.prompt', 2)]),
      ],
      ['entry'],
    );

    const result = compareModelTemplatePartialCycles(base, head);
    expect(result.status).toBe('complete');
    expect(result.cycles).toEqual([
      {
        classification: 'existing-cycle-exposed',
        reachable: true,
        closedPath: ['dormantA', 'dormantB', 'dormantA'],
        members: ['dormantA', 'dormantB'],
        entryPath: ['entry', 'dormantA'],
        locations: [loc('dormantA.prompt', 2, 1), loc('dormantB.prompt', 2, 1)],
        evidenceLevel: 'model_inferred',
      },
      {
        classification: 'already-reachable',
        reachable: true,
        closedPath: ['hotA', 'hotB', 'hotA'],
        members: ['hotA', 'hotB'],
        entryPath: ['entry', 'hotA'],
        locations: [loc('hotA.prompt', 1, 1), loc('hotB.prompt', 1, 1)],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores repeated acyclic includes in a diamond graph', () => {
    const graph = snap(
      [
        tpl('entry', [inc('left'), inc('right'), inc('left', 'unconditional', 'entry.prompt', 2)]),
        tpl('left', [inc('shared')]),
        tpl('right', [inc('shared')]),
        tpl('shared'),
      ],
      ['entry'],
    );

    const result = compareModelTemplatePartialCycles(graph, graph);
    expect(result).toEqual({
      validatorVersion: MODEL_TEMPLATE_PARTIAL_CYCLE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      cycles: [],
      diagnostics: [],
    });
  });

  it('reports disconnected cycles as unreachable without falsely marking them newly reachable', () => {
    const base = snap([tpl('entry')], ['entry']);
    const head = snap(
      [
        tpl('entry'),
        tpl('isoA', [inc('isoB', 'unconditional', 'isoA.prompt', 2)]),
        tpl('isoB', [inc('isoA', 'unconditional', 'isoB.prompt', 3)]),
      ],
      ['entry'],
    );

    const result = compareModelTemplatePartialCycles(base, head);
    expect(result.status).toBe('complete');
    expect(result.cycles).toEqual([
      {
        classification: 'unreachable',
        reachable: false,
        closedPath: ['isoA', 'isoB', 'isoA'],
        members: ['isoA', 'isoB'],
        entryPath: [],
        locations: [loc('isoA.prompt', 2, 1), loc('isoB.prompt', 3, 1)],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('marks dynamic and conditional includes as uncertain without treating them as unconditional cycles', () => {
    const base = snap([tpl('entry')], ['entry']);
    const head = snap(
      [
        tpl('entry', [
          inc('entry', 'conditional', 'entry.prompt', 2),
          inc(null, 'dynamic', 'entry.prompt', 3),
        ]),
      ],
      ['entry'],
    );

    const result = compareModelTemplatePartialCycles(base, head);
    expect(result.status).toBe('uncertain');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.cycles).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'conditional-include',
        side: 'head',
        templateId: 'entry',
        targetId: 'entry',
        location: loc('entry.prompt', 2, 1),
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'dynamic-include',
        side: 'head',
        templateId: 'entry',
        targetId: null,
        location: loc('entry.prompt', 3, 1),
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports missing targets and unknown entry points as uncertain diagnostics', () => {
    const base = snap([tpl('entry', [inc('leaf')]), tpl('leaf')], ['entry']);
    const head = snap(
      [
        tpl('entry', [
          inc('missing', 'unconditional', 'entry.prompt', 4),
          inc(null, 'unconditional', 'entry.prompt', 5),
        ]),
      ],
      ['entry', 'absent-entry'],
    );

    const result = compareModelTemplatePartialCycles(base, head);
    expect(result.status).toBe('uncertain');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.cycles).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-entry-point',
        side: 'head',
        entryPoint: 'absent-entry',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'missing-target',
        side: 'head',
        templateId: 'entry',
        targetId: null,
        location: loc('entry.prompt', 5, 1),
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'missing-target',
        side: 'head',
        templateId: 'entry',
        targetId: 'missing',
        location: loc('entry.prompt', 4, 1),
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('is invariant under input permutations of templates, includes, and entry points', () => {
    const base = snap([tpl('entry', [inc('a')]), tpl('a'), tpl('b')], ['entry']);
    const headA = snap(
      [
        tpl('entry', [
          inc('a', 'unconditional', 'entry.prompt', 2),
          inc('c', 'unconditional', 'entry.prompt', 3),
        ]),
        tpl('a', [inc('b', 'unconditional', 'a.prompt', 2)]),
        tpl('b', [inc('a', 'unconditional', 'b.prompt', 2)]),
        tpl('c', [inc('c', 'unconditional', 'c.prompt', 2)]),
      ],
      ['entry', 'c'],
    );
    const headB = snap(
      [
        tpl('c', [inc('c', 'unconditional', 'c.prompt', 2)]),
        tpl('b', [inc('a', 'unconditional', 'b.prompt', 2)]),
        tpl('entry', [
          inc('c', 'unconditional', 'entry.prompt', 3),
          inc('a', 'unconditional', 'entry.prompt', 2),
        ]),
        tpl('a', [inc('b', 'unconditional', 'a.prompt', 2)]),
      ],
      ['c', 'entry'],
    );

    expect(compareModelTemplatePartialCycles(base, headA)).toEqual(
      compareModelTemplatePartialCycles(base, headB),
    );
  });

  it('returns inconclusive for malformed inputs, duplicate template IDs, or extra body fields', () => {
    const valid = snap([tpl('entry')], ['entry']);
    const withBody = {
      templates: [
        {
          id: 'entry',
          location: loc('entry.prompt'),
          includes: [],
          body: 'do not expand prompt bodies',
        },
      ],
      entryPoints: ['entry'],
    } as unknown as ModelTemplatePartialSnapshot;
    const duplicate = snap([tpl('entry'), tpl('entry')], ['entry']);

    for (const bad of [withBody, duplicate, null as unknown as ModelTemplatePartialSnapshot]) {
      expect(compareModelTemplatePartialCycles(valid, bad)).toEqual({
        validatorVersion: MODEL_TEMPLATE_PARTIAL_CYCLE_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        cycles: [],
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });
});
