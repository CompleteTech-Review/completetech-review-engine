import { describe, expect, it } from 'vitest';
import {
  ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS,
  compareIcuRichTextArgumentScope,
  type IcuRichTextArgumentScopeInput,
  type IcuRichTextArgumentScopeObservation,
  type IcuRichTextScopeBranch,
  type IcuRichTextScopeNode,
} from '../src/icu-rich-text-argument-scope.js';
import { ICU_RICH_TEXT_PARITY_LIMITS } from '../src/icu-rich-text-parity.js';

const sourceLoc = { file: 'en.json', line: 10, column: 2 };
const targetLoc = { file: 'fr.json', line: 14, column: 5 };

const arg = (name: string, location?: typeof sourceLoc): IcuRichTextScopeNode => ({
  kind: 'argument',
  name,
  ...(location ? { location } : {}),
});

const tag = (
  id: string,
  children: readonly IcuRichTextScopeNode[] = [],
  location?: typeof sourceLoc,
): IcuRichTextScopeNode => ({
  kind: 'tag',
  id,
  children,
  ...(location ? { location } : {}),
});

const plural = (
  name: string,
  branches: readonly IcuRichTextScopeBranch[],
): IcuRichTextScopeNode => ({
  kind: 'plural',
  name,
  branches,
});

const select = (
  name: string,
  branches: readonly IcuRichTextScopeBranch[],
): IcuRichTextScopeNode => ({
  kind: 'select',
  name,
  branches,
});

const obs = (
  messageId: string,
  nodes: readonly IcuRichTextScopeNode[],
  location = sourceLoc,
): IcuRichTextArgumentScopeObservation => ({
  messageId,
  location,
  status: 'parsed',
  nodes,
});

const input = (
  source: readonly IcuRichTextArgumentScopeObservation[],
  target: readonly IcuRichTextArgumentScopeObservation[],
): IcuRichTextArgumentScopeInput => ({
  source,
  target,
});

describe('ICU rich text argument scope', () => {
  it('reuses the existing ICU depth and node limits', () => {
    expect(ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxNestingDepth).toBe(
      ICU_RICH_TEXT_PARITY_LIMITS.maxNestingDepth,
    );
    expect(ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxNodesPerInventory).toBe(
      ICU_RICH_TEXT_PARITY_LIMITS.maxNodesPerInventory,
    );
  });

  it('detects a name moved outside a link while tag tree and counts stay unchanged', () => {
    const argSourceLoc = { file: 'en.json', line: 10, column: 12 };
    const argTargetLoc = { file: 'fr.json', line: 14, column: 20 };
    const result = compareIcuRichTextArgumentScope(
      input(
        [obs('welcome', [tag('link', [arg('name', argSourceLoc)])])],
        [obs('welcome', [tag('link', []), arg('name', argTargetLoc)], targetLoc)],
      ),
    );

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'argument-scope-mismatch',
        messageId: 'welcome',
        argumentName: 'name',
        selectorPath: [],
        tagPath: [],
        sourceCount: 0,
        targetCount: 1,
        sourceLocation: sourceLoc,
        targetLocation: argTargetLoc,
      },
      {
        code: 'argument-scope-mismatch',
        messageId: 'welcome',
        argumentName: 'name',
        selectorPath: [],
        tagPath: ['link'],
        sourceCount: 1,
        targetCount: 0,
        sourceLocation: argSourceLoc,
        targetLocation: targetLoc,
      },
    ]);
  });

  it('detects swapped arguments in sibling tags', () => {
    const result = compareIcuRichTextArgumentScope(
      input(
        [obs('summary', [tag('a', [arg('first')]), tag('b', [arg('second')])])],
        [obs('summary', [tag('a', [arg('second')]), tag('b', [arg('first')])], targetLoc)],
      ),
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'argument-scope-mismatch',
        messageId: 'summary',
        argumentName: 'first',
        selectorPath: [],
        tagPath: ['a'],
        sourceCount: 1,
        targetCount: 0,
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
      {
        code: 'argument-scope-mismatch',
        messageId: 'summary',
        argumentName: 'second',
        selectorPath: [],
        tagPath: ['a'],
        sourceCount: 0,
        targetCount: 1,
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
      {
        code: 'argument-scope-mismatch',
        messageId: 'summary',
        argumentName: 'first',
        selectorPath: [],
        tagPath: ['b'],
        sourceCount: 0,
        targetCount: 1,
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
      {
        code: 'argument-scope-mismatch',
        messageId: 'summary',
        argumentName: 'second',
        selectorPath: [],
        tagPath: ['b'],
        sourceCount: 1,
        targetCount: 0,
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ]);
  });

  it('tracks repeated arguments moving between scopes when total counts match', () => {
    const result = compareIcuRichTextArgumentScope(
      input(
        [obs('repeat', [tag('strong', [arg('count'), arg('count')]), arg('count')])],
        [obs('repeat', [tag('strong', [arg('count')]), arg('count'), arg('count')], targetLoc)],
      ),
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'argument-scope-mismatch',
        messageId: 'repeat',
        argumentName: 'count',
        selectorPath: [],
        tagPath: [],
        sourceCount: 1,
        targetCount: 2,
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
      {
        code: 'argument-scope-mismatch',
        messageId: 'repeat',
        argumentName: 'count',
        selectorPath: [],
        tagPath: ['strong'],
        sourceCount: 2,
        targetCount: 1,
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ]);
  });

  it('detects argument scope moves across nested tags', () => {
    const result = compareIcuRichTextArgumentScope(
      input(
        [obs('nested', [tag('outer', [tag('inner', [arg('user')])])])],
        [obs('nested', [tag('outer', [arg('user'), tag('inner', [])])], targetLoc)],
      ),
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'argument-scope-mismatch',
        messageId: 'nested',
        argumentName: 'user',
        selectorPath: [],
        tagPath: ['outer'],
        sourceCount: 0,
        targetCount: 1,
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
      {
        code: 'argument-scope-mismatch',
        messageId: 'nested',
        argumentName: 'user',
        selectorPath: [],
        tagPath: ['outer', 'inner'],
        sourceCount: 1,
        targetCount: 0,
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ]);
  });

  it('permits ordinary reordering within the same scope without retaining text', () => {
    const result = compareIcuRichTextArgumentScope(
      input(
        [obs('order', [arg('first'), tag('b', [arg('midA'), arg('midB')]), arg('second')])],
        [
          obs(
            'order',
            [arg('second'), tag('b', [arg('midB'), arg('midA')]), arg('first')],
            targetLoc,
          ),
        ],
      ),
    );

    expect(result.status).toBe('checked');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps an unmatched plural category inconclusive while checking matched branches', () => {
    const result = compareIcuRichTextArgumentScope(
      input(
        [
          obs('items', [
            plural('count', [
              { selector: 'one', children: [tag('link', [arg('name')])] },
              { selector: 'other', children: [tag('link', [arg('name')])] },
            ]),
          ]),
        ],
        [
          obs(
            'items',
            [
              plural('count', [
                { selector: 'one', children: [tag('link', [arg('name')])] },
                { selector: 'few', children: [arg('name'), tag('link', [])] },
                { selector: 'other', children: [tag('link', []), arg('name')] },
              ]),
            ],
            targetLoc,
          ),
        ],
      ),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'unmatched-branch',
        messageId: 'items',
        selectorPath: ['plural:count'],
        branchSelector: 'few',
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
      {
        code: 'argument-scope-mismatch',
        messageId: 'items',
        argumentName: 'name',
        selectorPath: ['plural:count=other'],
        tagPath: [],
        sourceCount: 0,
        targetCount: 1,
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
      {
        code: 'argument-scope-mismatch',
        messageId: 'items',
        argumentName: 'name',
        selectorPath: ['plural:count=other'],
        tagPath: ['link'],
        sourceCount: 1,
        targetCount: 0,
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ]);
  });

  it('keeps an unavailable target inconclusive', () => {
    const result = compareIcuRichTextArgumentScope(
      input(
        [obs('unavailableMsg', [tag('link', [arg('name')])])],
        [{ messageId: 'unavailableMsg', location: targetLoc, status: 'unavailable' }],
      ),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'syntax-unavailable',
        messageId: 'unavailableMsg',
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ]);
  });

  it('keeps ambiguous repeated selector nodes inconclusive', () => {
    const result = compareIcuRichTextArgumentScope(
      input(
        [
          obs('ambiguous', [
            select('kind', [{ selector: 'a', children: [arg('x')] }]),
            select('kind', [{ selector: 'a', children: [arg('y')] }]),
          ]),
        ],
        [
          obs(
            'ambiguous',
            [
              select('kind', [{ selector: 'a', children: [arg('y')] }]),
              select('kind', [{ selector: 'a', children: [arg('x')] }]),
            ],
            targetLoc,
          ),
        ],
      ),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-branch',
        messageId: 'ambiguous',
        selectorPath: ['select:kind'],
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ]);
  });

  it('reports tag-tree-changed and argument-count-changed as inconclusive', () => {
    const tagChanged = compareIcuRichTextArgumentScope(
      input(
        [obs('m', [tag('link', [arg('name')])])],
        [obs('m', [tag('strong', [arg('name')])], targetLoc)],
      ),
    );
    expect(tagChanged.status).toBe('inconclusive');
    expect(tagChanged.diagnostics).toEqual([
      {
        code: 'tag-tree-changed',
        messageId: 'm',
        selectorPath: [],
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ]);

    const countChanged = compareIcuRichTextArgumentScope(
      input(
        [obs('m', [tag('link', [arg('name')])])],
        [obs('m', [tag('link', []), arg('name'), arg('name')], targetLoc)],
      ),
    );
    expect(countChanged.status).toBe('inconclusive');
    expect(countChanged.diagnostics).toEqual([
      {
        code: 'argument-count-changed',
        messageId: 'm',
        selectorPath: [],
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ]);
  });

  it('rejects unknown fields, cycles, shared references, and excessive nesting depth', () => {
    const withText = {
      kind: 'argument',
      name: 'user',
      text: 'do not retain translated text',
    } as unknown as IcuRichTextScopeNode;
    expect(() => compareIcuRichTextArgumentScope(input([obs('m', [withText])], []))).toThrow(
      'invalid input',
    );

    const cyclic: { kind: 'tag'; id: string; children: unknown[] } = {
      kind: 'tag',
      id: 'b',
      children: [],
    };
    cyclic.children.push(cyclic);
    expect(() =>
      compareIcuRichTextArgumentScope(
        input([obs('m', [cyclic as unknown as IcuRichTextScopeNode])], []),
      ),
    ).toThrow('invalid input');

    const shared = arg('x');
    expect(() => compareIcuRichTextArgumentScope(input([obs('m', [shared, shared])], []))).toThrow(
      'invalid input',
    );

    let deep: IcuRichTextScopeNode = arg('x');
    for (let i = 0; i <= ICU_RICH_TEXT_PARITY_LIMITS.maxNestingDepth + 1; i++) {
      deep = tag('t', [deep]);
    }
    expect(() => compareIcuRichTextArgumentScope(input([obs('m', [deep])], []))).toThrow(
      'resource limit',
    );
  });
});
