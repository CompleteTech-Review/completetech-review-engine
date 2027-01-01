import { describe, expect, it } from 'vitest';
import {
  compareIcuSelectBranchEmptyOutput,
  ICU_SELECT_BRANCH_EMPTY_OUTPUT_VERSION,
  type IcuOutputNode,
  type IcuSelectBranchEmptyOutputObservation,
} from '../src/icu-select-branch-empty-output.js';

const obs = (
  id: string,
  nodes: readonly IcuOutputNode[],
  file = 'en.json',
): IcuSelectBranchEmptyOutputObservation => ({
  id,
  location: { file, line: 1, column: 1 },
  status: 'parsed',
  nodes,
});
const select = (
  branches: readonly { selector: string; nodes: readonly IcuOutputNode[] }[],
  name = 'audience',
): IcuOutputNode => ({ type: 'select', name, branches });
const base = (
  source: IcuSelectBranchEmptyOutputObservation,
  target: IcuSelectBranchEmptyOutputObservation,
) => ({
  targetLocale: 'fr-FR',
  source: [source],
  target: [target],
  requiredMessageIds: ['notice'],
  sourceComplete: true,
  targetComplete: true,
});

describe('ICU select branch empty output', () => {
  it('finds only newly empty branch paths regardless of selector order', () => {
    const source = obs('notice', [
      select([
        { selector: 'admin', nodes: [{ type: 'text', value: 'Welcome' }] },
        { selector: 'guest', nodes: [{ type: 'argument' }] },
        { selector: 'other', nodes: [{ type: 'text', value: 'Default' }] },
      ]),
    ]);
    const target = obs(
      'notice',
      [
        select([
          { selector: 'other', nodes: [{ type: 'text', value: 'Défaut' }] },
          { selector: 'guest', nodes: [{ type: 'argument' }] },
          { selector: 'admin', nodes: [{ type: 'text', value: ' \n ' }] },
        ]),
      ],
      'fr.json',
    );
    expect(compareIcuSelectBranchEmptyOutput(base(source, target))).toMatchObject({
      validatorVersion: ICU_SELECT_BRANCH_EMPTY_OUTPUT_VERSION,
      status: 'checked',
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          code: 'newly-empty-branch',
          selectorPath: ['audience', 'admin'],
          sourceLocation: { file: 'en.json', line: 1 },
          targetLocation: { file: 'fr.json', line: 1 },
        },
      ],
    });
  });

  it('checks nested selector branches by full explicit path', () => {
    const nested = (empty: boolean) =>
      select(
        [
          {
            selector: 'formal',
            nodes: empty ? [{ type: 'text', value: ' ' }] : [{ type: 'pound' }],
          },
          { selector: 'casual', nodes: [{ type: 'text', value: 'hey' }] },
        ],
        'tone',
      );
    const result = compareIcuSelectBranchEmptyOutput(
      base(
        obs('notice', [select([{ selector: 'member', nodes: [nested(false)] }])]),
        obs('notice', [select([{ selector: 'member', nodes: [nested(true)] }])], 'fr.json'),
      ),
    );
    expect(result.diagnostics.map((d) => d.selectorPath)).toEqual([
      ['audience', 'member', 'tone', 'formal'],
    ]);
  });

  it('traverses plural branches and compares their explicit labels', () => {
    const plural = (nodes: readonly IcuOutputNode[]): IcuOutputNode => ({
      type: 'plural',
      name: 'count',
      branches: [
        { selector: 'one', nodes },
        { selector: 'other', nodes: [{ type: 'argument' }] },
      ],
    });
    const result = compareIcuSelectBranchEmptyOutput(
      base(
        obs('notice', [plural([{ type: 'text', value: 'item' }])]),
        obs('notice', [plural([])], 'fr.json'),
      ),
    );
    expect(result.diagnostics.map((diagnostic) => diagnostic.selectorPath)).toEqual([
      ['count', 'one'],
    ]);
  });

  it('treats visible literals, arguments, and pound substitutions as output', () => {
    for (const node of [
      { type: 'text', value: 'Hi' },
      { type: 'argument' },
      { type: 'pound' },
    ] as const) {
      const result = compareIcuSelectBranchEmptyOutput(
        base(
          obs('notice', [select([{ selector: 'x', nodes: [node] }])]),
          obs('notice', [select([{ selector: 'x', nodes: [] }])], 'fr.json'),
        ),
      );
      expect(result.diagnostics).toHaveLength(1);
    }
  });

  it('does not treat empty formatting or rich text wrappers as output', () => {
    const source = obs('notice', [
      select([{ selector: 'x', nodes: [{ type: 'rich-text', children: [] }] }]),
    ]);
    const target = obs(
      'notice',
      [select([{ selector: 'x', nodes: [{ type: 'format', children: [] }] }])],
      'fr.json',
    );
    expect(compareIcuSelectBranchEmptyOutput(base(source, target)).diagnostics).toEqual([]);
  });

  it('does not report a deliberately empty source branch', () => {
    const result = compareIcuSelectBranchEmptyOutput(
      base(
        obs('notice', [select([{ selector: 'x', nodes: [] }])]),
        obs(
          'notice',
          [select([{ selector: 'x', nodes: [{ type: 'text', value: ' ' }] }])],
          'fr.json',
        ),
      ),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects selector nesting beyond the shared static analysis limit', () => {
    let tree: IcuOutputNode[] = [{ type: 'text', value: 'hello' }];
    for (let depth = 0; depth < 17; depth++)
      tree = [select([{ selector: 'x', nodes: tree }], `s${depth}`)];
    expect(() =>
      compareIcuSelectBranchEmptyOutput(base(obs('notice', tree), obs('notice', tree, 'fr.json'))),
    ).toThrow('resource limit');
  });
});
