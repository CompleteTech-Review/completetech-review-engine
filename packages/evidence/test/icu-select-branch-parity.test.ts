import { describe, expect, it } from 'vitest';
import {
  compareIcuSelectBranchParity,
  ICU_SELECT_BRANCH_PARITY_VERSION,
  type IcuSelectBranchParityInput,
} from '../src/icu-select-branch-parity.js';
import type { FormatJsMessageObservation } from '../src/formatjs-placeholder-parity.js';

const loc = (file: string, line: number) => ({ file, line, column: 1 });
const obs = (
  id: string,
  args: NonNullable<FormatJsMessageObservation['arguments']>,
  file = 'en.json',
  line = 1,
): FormatJsMessageObservation => ({
  id,
  location: loc(file, line),
  status: 'parsed',
  arguments: args,
});
const select = (
  branches: NonNullable<NonNullable<FormatJsMessageObservation['arguments']>[number]['branches']>,
) => ({ name: 'audience', kind: 'select', branches });
const base = (
  source: FormatJsMessageObservation,
  target: FormatJsMessageObservation,
): IcuSelectBranchParityInput => ({
  targetLocale: 'fr-FR',
  source: [source],
  target: [target],
  requiredMessageIds: ['notice'],
  sourceComplete: true,
  targetComplete: true,
});

describe('ICU ordinary select branch parity', () => {
  it('checks select branches when unrelated placeholder differences exceed the global diagnostic limit', () => {
    const source = Array.from({ length: 11 }, (_, index) =>
      obs(`message-${index}`, [
        select([{ selector: 'other', arguments: [{ name: 'branchOnly', kind: 'argument' }] }]),
        ...Array.from({ length: 999 }, (_, argument) => ({
          name: `source-${argument}`,
          kind: 'argument',
        })),
      ]),
    );
    const target = Array.from({ length: 11 }, (_, index) =>
      obs(
        `message-${index}`,
        [
          select([{ selector: 'other', arguments: [] }]),
          ...Array.from({ length: 999 }, (_, argument) => ({
            name: `target-${argument}`,
            kind: 'argument',
          })),
        ],
        'fr.json',
      ),
    );

    const result = compareIcuSelectBranchParity({
      targetLocale: 'fr-FR',
      source,
      target,
      requiredMessageIds: source.map(({ id }) => id),
      sourceComplete: true,
      targetComplete: true,
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toHaveLength(11);
    expect(result.diagnostics.every(({ code }) => code === 'missing-branch-argument')).toBe(true);
  });

  it('finds swapped branch arguments even when global argument sets match', () => {
    const result = compareIcuSelectBranchParity(
      base(
        obs('notice', [
          select([
            { selector: 'admin', arguments: [{ name: 'role', kind: 'argument' }] },
            { selector: 'other', arguments: [{ name: 'name', kind: 'argument' }] },
          ]),
        ]),
        obs(
          'notice',
          [
            select([
              { selector: 'other', arguments: [{ name: 'role', kind: 'argument' }] },
              { selector: 'admin', arguments: [{ name: 'name', kind: 'argument' }] },
            ]),
          ],
          'fr.json',
          8,
        ),
      ),
    );
    expect(result).toMatchObject({
      validatorVersion: ICU_SELECT_BRANCH_PARITY_VERSION,
      status: 'checked',
      evidenceLevel: 'static_tool',
    });
    expect(
      result.diagnostics.map(({ code, selector, argument }) => [code, selector, argument]),
    ).toEqual([
      ['added-branch-argument', 'admin', 'name'],
      ['missing-branch-argument', 'admin', 'role'],
      ['added-branch-argument', 'other', 'role'],
      ['missing-branch-argument', 'other', 'name'],
    ]);
    expect(result.diagnostics[0]).toMatchObject({
      sourceLocation: loc('en.json', 1),
      targetLocation: loc('fr.json', 8),
      selectorPath: ['audience', 'admin'],
    });
  });

  it('compares exact labels and reports a missing other branch', () => {
    const result = compareIcuSelectBranchParity(
      base(
        obs('notice', [
          select([
            { selector: 'admin', arguments: [] },
            { selector: 'other', arguments: [] },
          ]),
        ]),
        obs('notice', [select([{ selector: 'administrator', arguments: [] }])], 'fr.json'),
      ),
    );
    expect(result.diagnostics.map((d) => [d.code, d.selector, d.side])).toEqual([
      ['added-select-branch', 'administrator', undefined],
      ['missing-other-branch', undefined, 'target'],
      ['missing-select-branch', 'admin', undefined],
      ['missing-select-branch', 'other', undefined],
    ]);
  });

  it('reports a select present on only one side without marking the comparison inconclusive', () => {
    const source = obs('notice', [
      select([
        { selector: 'admin', arguments: [{ name: 'role', kind: 'argument' }] },
        { selector: 'other', arguments: [{ name: 'name', kind: 'argument' }] },
      ]),
    ]);
    const absent = compareIcuSelectBranchParity(base(source, obs('notice', [], 'fr.json')));
    expect(absent).toMatchObject({ status: 'checked' });
    expect(absent.diagnostics).toEqual([
      expect.objectContaining({
        code: 'missing-select',
        selectorPath: ['audience'],
        sourceLocation: loc('en.json', 1),
        targetLocation: loc('fr.json', 1),
      }),
    ]);

    const added = compareIcuSelectBranchParity(base(obs('notice', []), source));
    expect(added.status).toBe('checked');
    expect(added.diagnostics.map((d) => [d.code, d.selectorPath])).toEqual([
      ['added-select', ['audience']],
    ]);

    const renamed = compareIcuSelectBranchParity(
      base(
        source,
        obs('notice', [
          {
            name: 'persona',
            kind: 'select',
            branches: [
              { selector: 'admin', arguments: [{ name: 'role', kind: 'argument' }] },
              { selector: 'other', arguments: [{ name: 'name', kind: 'argument' }] },
            ],
          },
        ]),
      ),
    );
    expect(renamed.status).toBe('checked');
    expect(renamed.diagnostics.map((d) => [d.code, d.selectorPath])).toEqual([
      ['missing-select', ['audience']],
      ['added-select', ['persona']],
    ]);
  });

  it('reports a select added inside a plural branch as a select mismatch', () => {
    const nested = select([{ selector: 'other', arguments: [] }]);
    const result = compareIcuSelectBranchParity(
      base(
        obs('notice', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: 'few', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
        obs('notice', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: 'few', arguments: [nested] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
      ),
    );
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'added-select',
        selectorPath: ['count', 'few', 'audience'],
      }),
    ]);
  });

  it('compares nested selects only under plural categories shared by both sides', () => {
    const nested = () =>
      select([
        { selector: 'admin', arguments: [] },
        { selector: 'other', arguments: [] },
      ]);
    for (const kind of ['plural', 'selectordinal'] as const) {
      const result = compareIcuSelectBranchParity(
        base(
          obs('notice', [
            {
              name: 'count',
              kind,
              branches: [
                { selector: 'one', arguments: [nested()] },
                { selector: 'other', arguments: [nested()] },
              ],
            },
          ]),
          obs('notice', [
            {
              name: 'count',
              kind,
              branches: [{ selector: 'other', arguments: [nested()] }],
            },
          ]),
        ),
      );
      expect(result).toMatchObject({ status: 'checked', diagnostics: [] });
    }
  });

  it('allows branch reordering and locale-specific plural categories', () => {
    const make = (order: string[], plural: string[]) =>
      obs('notice', [
        select(
          order.map((selector) => ({
            selector,
            arguments:
              selector === 'other'
                ? [
                    {
                      name: 'count',
                      kind: 'plural',
                      branches: plural.map((p) => ({ selector: p, arguments: [] })),
                    },
                  ]
                : [],
          })),
        ),
      ]);
    const result = compareIcuSelectBranchParity(
      base(
        make(['admin', 'other'], ['one', 'other']),
        make(['other', 'admin'], ['one', 'few', 'other']),
      ),
    );
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('retains nested selector paths and marks repeated selectors inconclusive', () => {
    const nested = (twice: boolean) =>
      obs('notice', [
        select([
          {
            selector: 'other',
            arguments: [
              select([
                { selector: 'x', arguments: [{ name: 'xArg', kind: 'argument' }] },
                { selector: 'other', arguments: [] },
                ...(twice ? [{ selector: 'x', arguments: [] }] : []),
              ]),
            ],
          },
        ]),
      ]);
    const result = compareIcuSelectBranchParity(base(nested(false), nested(true)));
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'ambiguous-select',
        selectorPath: ['audience', 'other', 'audience'],
      }),
    );
  });

  it('retains selects nested under repeated argument names on either side', () => {
    const audience = (includeRole: boolean) =>
      select([
        {
          selector: 'other',
          arguments: includeRole ? [{ name: 'role', kind: 'argument' }] : [],
        },
      ]);
    const repeatedTarget = compareIcuSelectBranchParity(
      base(
        obs('notice', [audience(true)]),
        obs('notice', [audience(false), audience(true)], 'fr.json'),
      ),
    );
    expect(repeatedTarget.status).toBe('inconclusive');
    expect(repeatedTarget.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'ambiguous-select',
        selectorPath: ['audience'],
      }),
    );

    const repeatedSource = compareIcuSelectBranchParity(
      base(
        obs('notice', [audience(false), audience(true)]),
        obs('notice', [audience(true)], 'fr.json'),
      ),
    );
    expect(repeatedSource.status).toBe('inconclusive');
    expect(repeatedSource.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'ambiguous-select',
        selectorPath: ['audience'],
      }),
    );
  });

  it('retains nested selects under repeated plural argument names', () => {
    const count = (withSelect: boolean, withRole = false) => ({
      name: 'count',
      kind: 'plural',
      branches: [
        {
          selector: 'other',
          arguments: withSelect
            ? [
                select([
                  {
                    selector: 'other',
                    arguments: withRole ? [{ name: 'role', kind: 'argument' }] : [],
                  },
                ]),
              ]
            : [],
        },
      ],
    });
    const result = compareIcuSelectBranchParity(
      base(
        obs('notice', [count(true, true)]),
        obs('notice', [count(true), count(true, true)], 'fr.json'),
      ),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'ambiguous-select',
        selectorPath: ['count', 'other', 'audience'],
      }),
    );
  });

  it('treats partial inventories and unsupported observations as inconclusive', () => {
    const missing = compareIcuSelectBranchParity({
      ...base(obs('notice', []), obs('notice', [])),
      source: [],
      sourceComplete: false,
    });
    expect(missing.status).toBe('inconclusive');
    expect(missing.diagnostics[0]?.code).toBe('unknown-message');
    const unsupported = compareIcuSelectBranchParity(
      base(
        {
          id: 'notice',
          location: loc('en.json', 1),
          status: 'unsupported',
          reason: 'parser-limit',
        },
        obs('notice', []),
      ),
    );
    expect(unsupported.status).toBe('inconclusive');
    expect(unsupported.diagnostics[0]).toMatchObject({
      code: 'unsupported-syntax',
      reason: 'parser-limit',
    });
  });
});
