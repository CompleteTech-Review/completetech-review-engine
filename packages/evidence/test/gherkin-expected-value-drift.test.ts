import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinExpectedValueDrift,
  type GherkinExpectedValueDriftRevision,
  type GherkinExpectedValueOutline,
} from '../src/gherkin-expected-value-drift.js';

const issue = { kind: 'issue', identifier: 'acme/shop#7', source: 'linked' } as const;
const project = { kind: 'project_requirement', identifier: 'acme/plan/R7' } as const;
const headers = ['tier', 'zone', 'rate', 'fee'];
const row = (line: number, rate: string, tier = 'input-private') => ({
  line,
  cells: [tier, 'zone-private', rate, 'fee-private'],
});
const block = (line: number, ...rows: ReturnType<typeof row>[]) => ({ line, headers, rows });

const before: GherkinExpectedValueOutline = {
  id: 'pricing',
  path: 'old.feature',
  line: 2,
  name: 'Price an order',
  references: [issue],
  steps: [{ line: 3, text: 'Given <tier>', placeholders: ['tier'] }],
  inputColumns: ['tier', 'zone'],
  expectedColumns: ['rate', 'fee'],
  examples: [block(4, row(6, 'old-private'))],
};
const after: GherkinExpectedValueOutline = {
  ...before,
  path: 'new.feature',
  line: 20,
  name: 'Compute the price',
  examples: [block(30, row(32, 'new-private'))],
};

const revision = (
  outline: GherkinExpectedValueOutline,
  overrides: Partial<GherkinExpectedValueDriftRevision> = {},
): GherkinExpectedValueDriftRevision => ({
  outlines: [outline],
  authorizedTargets: [issue],
  inventoryComplete: true,
  ...overrides,
});

const compare = (left: GherkinExpectedValueOutline, right: GherkinExpectedValueOutline) =>
  analyzeGherkinExpectedValueDrift({ before: revision(left), after: revision(right) });

const oldLocation = { path: 'old.feature', outlineLine: 2, examplesLine: 4, rowLine: 6 };
const newLocation = { path: 'new.feature', outlineLine: 20, examplesLine: 30, rowLine: 32 };

describe('Gherkin expected value drift', () => {
  it('follows the caller pair across moves and renames, with only projected target and row metadata', () => {
    const target = { ...issue, body: 'body-private' };
    const result = analyzeGherkinExpectedValueDrift({
      before: revision(before, { authorizedTargets: [target, target] }),
      after: revision({
        ...after,
        references: [],
        examples: [{ ...after.examples[0]!, references: [issue] }],
      }),
    });
    expect(result.drifts).toEqual([
      {
        outlineId: 'pricing',
        target: issue,
        beforeRows: [oldLocation],
        afterRows: [newLocation],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.summary).toEqual({
      inventoryComplete: true,
      driftCount: 1,
      evidenceLevel: 'model_inferred',
    });
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('compares named input and output tuples across reordered and regrouped blocks', () => {
    const left = {
      ...before,
      examples: [block(10, row(12, 'same', 'silver')), block(4, row(6, 'old-private'))],
    };
    const reordered = {
      ...after,
      inputColumns: ['zone', 'tier'],
      expectedColumns: ['fee', 'rate'],
      examples: [
        {
          line: 30,
          headers: ['fee', 'zone', 'rate', 'tier'],
          rows: [
            { line: 33, cells: ['fee-private', 'zone-private', 'same', 'silver'] },
            { line: 32, cells: ['fee-private', 'zone-private', 'old-private', 'input-private'] },
          ],
        },
      ],
    };
    expect(compare(left, reordered).drifts).toEqual([]);
    reordered.examples[0]!.rows[1]!.cells[0] = 'changed-fee';
    expect(compare(left, reordered).drifts).toMatchObject([
      { beforeRows: [oldLocation], afterRows: [newLocation] },
    ]);
  });

  it('ignores changed, removed and added inputs, including delimiter collisions', () => {
    const left = {
      ...before,
      examples: [block(4, { line: 6, cells: ['a|b', 'c', 'old', '0'] }, row(7, 'old', 'removed'))],
    };
    const right = {
      ...after,
      examples: [block(30, { line: 32, cells: ['a', 'b|c', 'new', '0'] }, row(33, 'new', 'added'))],
    };
    expect(compare(left, right).drifts).toEqual([]);
  });

  it('retains all agreeing duplicates once and distinguishes delimited output tuples', () => {
    const old = { line: 6, cells: ['', 'zone', 'a|b', 'c'] };
    const next = { line: 32, cells: ['', 'zone', 'a', 'b|c'] };
    const left = { ...before, examples: [block(8, { ...old, line: 10 }), block(4, old)] };
    const right = { ...after, examples: [block(30, { ...next, line: 33 }, next)] };
    expect(compare(left, left).drifts).toEqual([]);
    expect(compare(left, right).drifts).toMatchObject([
      {
        beforeRows: [oldLocation, { ...oldLocation, examplesLine: 8, rowLine: 10 }],
        afterRows: [newLocation, { ...newLocation, rowLine: 33 }],
      },
    ]);
  });

  it('excludes contradictory inputs on either side without discarding other inputs or targets', () => {
    const mixed = revision(
      {
        ...before,
        references: [],
        examples: [
          { ...block(4, row(6, 'old'), row(7, 'old', 'other')), references: [issue, project] },
          { ...block(8, row(10, 'conflict'), row(11, 'old')), references: [issue] },
        ],
      },
      { authorizedTargets: [issue, project] },
    );
    const clean = revision(
      {
        ...after,
        references: [project, issue],
        examples: [block(30, row(32, 'new'), row(33, 'new', 'other'))],
      },
      { authorizedTargets: [project, issue] },
    );
    for (const [left, right] of [
      [mixed, clean],
      [clean, mixed],
    ] as const) {
      const result = analyzeGherkinExpectedValueDrift({ before: left, after: right });
      expect(
        result.drifts.map((d) => [
          d.target,
          (left === mixed ? d.beforeRows : d.afterRows).map((r) => r.rowLine),
        ]),
      ).toEqual([
        [issue, [7]],
        [project, [6]],
        [project, [7]],
      ]);
    }
  });

  it('never infers outline identity or compares changed classifications', () => {
    expect(compare(before, { ...before, id: 'other', examples: after.examples }).drifts).toEqual(
      [],
    );
    expect(compare(before, { ...after, inputColumns: ['tier'] }).drifts).toEqual([]);
    expect(
      compare(before, {
        ...after,
        expectedColumns: ['fee', 'zone'],
        inputColumns: ['tier', 'rate'],
      }).drifts,
    ).toEqual([]);
    expect(compare(before, { ...after, expectedColumns: ['rate'] }).drifts).toEqual([]);
  });

  it('requires the same uniquely authorized target on both sides', () => {
    const otherKind = { ...issue, kind: 'project_requirement' } as const;
    const otherSource = { ...issue, source: 'other' };
    const denied = [
      revision(after, { authorizedTargets: [] }),
      revision(after, { authorizedTargets: [issue, otherSource] }),
      revision(after, { authorizedTargets: [otherSource] }),
      revision({ ...after, references: [otherKind] }, { authorizedTargets: [otherKind] }),
      revision({ ...after, references: [project] }, { authorizedTargets: [issue, project] }),
      revision({ ...after, references: [] }),
    ];
    const snapshot = structuredClone(denied);
    for (const side of denied) {
      expect(
        analyzeGherkinExpectedValueDrift({ before: revision(before), after: side }).drifts,
      ).toEqual([]);
      expect(
        analyzeGherkinExpectedValueDrift({ before: side, after: revision(before) }).drifts,
      ).toEqual([]);
    }
    expect(denied).toEqual(snapshot);
  });

  it('leaves incomplete inventories unassessed even for a listed target', () => {
    for (const complete of [false, true]) {
      const result = analyzeGherkinExpectedValueDrift({
        before: revision(before, { inventoryComplete: complete }),
        after: revision(after, { inventoryComplete: !complete }),
      });
      expect(result.drifts).toEqual([]);
      expect(result.summary.inventoryComplete).toBe(false);
    }
  });

  it('skips missing classifications and unstable usable headers, preserving valid siblings of binding errors', () => {
    const missing = {
      line: 40,
      headers: ['tier', 'zone', 'rate'],
      rows: [{ line: 42, cells: ['input-private', 'zone-private', 'new'] }],
    };
    expect(compare(before, { ...after, examples: [missing] }).drifts).toEqual([]);
    const extra = {
      line: 40,
      headers: [...headers, 'note'],
      rows: [{ line: 42, cells: [...row(42, 'new').cells, 'x'] }],
    };
    expect(compare(before, { ...after, examples: [...after.examples, extra] }).drifts).toEqual([]);
    const valid = {
      ...after,
      examples: [
        block(30, row(32, 'new'), { line: 33, cells: ['ragged'] }),
        { ...block(40, row(42, 'bad')), headers: ['tier', 'tier', 'rate', 'fee'] },
        { ...block(50, row(52, 'bad')), headers: ['missing', 'zone', 'rate', 'fee'] },
        block(60),
      ],
    };
    expect(compare(before, valid).drifts).toMatchObject([{ afterRows: [newLocation] }]);
    expect(compare(before, { ...after, examples: [] }).drifts).toEqual([]);
  });

  it('is deterministic under permutations of outlines, targets, blocks and rows', () => {
    const make = (base: GherkinExpectedValueOutline, reverse: boolean) => {
      const order = <T>(items: T[]) => (reverse ? items.reverse() : items);
      const outline = {
        ...base,
        references: order([project, issue]),
        examples: order([
          ...base.examples,
          block(50, ...order([row(55, base.path, 'b'), row(53, base.path, 'a')])),
        ]),
      };
      return revision(outline, {
        outlines: order([outline, { ...outline, id: 'another', path: 'second.feature' }]),
        authorizedTargets: order([project, issue]),
      });
    };
    const run = (reverse: boolean) =>
      analyzeGherkinExpectedValueDrift({
        before: make(before, reverse),
        after: make(after, !reverse),
      });
    expect(run(true).drifts).toHaveLength(12);
    expect(run(true)).toEqual(run(false));
  });

  it('bounds candidate expansion before resolving an ambiguous link for every row', () => {
    const many = Array.from({ length: 250 }, (_, i) => row(6 + i, 'private'));
    const targets = many.map(({ line }) => ({ ...issue, source: String(line) }));
    expect(() =>
      analyzeGherkinExpectedValueDrift({
        before: revision(
          { ...before, examples: [block(4, ...many)] },
          { authorizedTargets: targets },
        ),
        after: revision(after),
      }),
    ).toThrow(/^Invalid gherkin expected value drift input$/);
  });

  it('rejects ambiguous identities, invalid classifications and oversized input without leaking values', () => {
    for (const outlines of [
      [before, { ...before, path: 'other.feature' }],
      [before, { ...before, id: 'other' }],
      [{ ...before, id: '' }],
      [{ ...before, inputColumns: ['rate'] }],
      [{ ...before, expectedColumns: ['fee', 'fee'] }],
      [{ ...before, inputColumns: [] }],
      [{ ...before, examples: [block(4, row(6, 'one'), row(6, 'two'))] }],
      [{ ...before, examples: [block(4, row(6, 'private'.repeat(100)))] }],
      [
        {
          ...before,
          examples: [block(4, { line: 6, cells: Array<string>(10001).fill('private') })],
        },
      ],
      Array<GherkinExpectedValueOutline>(10001).fill(before),
    ]) {
      expect(() =>
        analyzeGherkinExpectedValueDrift({
          before: revision(before, { outlines }),
          after: revision(after),
        }),
      ).toThrow(/^Invalid gherkin expected value drift input$/);
    }
  });
});
