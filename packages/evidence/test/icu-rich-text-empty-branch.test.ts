import { describe, expect, it } from 'vitest';
import {
  ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS,
  ICU_RICH_TEXT_EMPTY_BRANCH_VERSION,
  compareIcuRichTextEmptyBranches,
  type IcuRichTextEmptyBranchBranch,
  type IcuRichTextEmptyBranchInput,
  type IcuRichTextEmptyBranchNode,
  type IcuRichTextEmptyBranchObservation,
} from '../src/icu-rich-text-empty-branch.js';
import {
  ICU_RICH_TEXT_PARITY_LIMITS,
  type IcuRichTextLocation,
} from '../src/icu-rich-text-parity.js';

const sourceLoc = { file: 'en.json', line: 10, column: 2 };
const targetLoc = { file: 'fr.json', line: 14, column: 5 };
const tagSourceLoc = { file: 'en.json', line: 10, column: 12 };
const tagTargetLoc = { file: 'fr.json', line: 14, column: 16 };

const lit = (text: string, location?: IcuRichTextLocation): IcuRichTextEmptyBranchNode => ({
  kind: 'literal',
  text,
  ...(location ? { location } : {}),
});

const arg = (name: string, location?: IcuRichTextLocation): IcuRichTextEmptyBranchNode => ({
  kind: 'argument',
  name,
  ...(location ? { location } : {}),
});

const pound = (location?: IcuRichTextLocation): IcuRichTextEmptyBranchNode => ({
  kind: 'pound',
  ...(location ? { location } : {}),
});

const unsupported = (location?: IcuRichTextLocation): IcuRichTextEmptyBranchNode => ({
  kind: 'unsupported',
  ...(location ? { location } : {}),
});

const tag = (
  id: string,
  occurrence: string,
  children: readonly IcuRichTextEmptyBranchNode[],
  location?: IcuRichTextLocation,
): IcuRichTextEmptyBranchNode => ({
  kind: 'tag',
  id,
  occurrence,
  children,
  ...(location ? { location: { ...location } } : {}),
});

const select = (
  name: string,
  branches: readonly IcuRichTextEmptyBranchBranch[],
  location?: IcuRichTextLocation,
): IcuRichTextEmptyBranchNode => ({
  kind: 'select',
  name,
  branches,
  ...(location ? { location } : {}),
});

const plural = (
  name: string,
  branches: readonly IcuRichTextEmptyBranchBranch[],
  location?: IcuRichTextLocation,
): IcuRichTextEmptyBranchNode => ({
  kind: 'plural',
  name,
  branches,
  ...(location ? { location } : {}),
});

const obs = (
  messageId: string,
  nodes: readonly IcuRichTextEmptyBranchNode[],
  location: IcuRichTextLocation = sourceLoc,
): IcuRichTextEmptyBranchObservation => ({
  messageId,
  location: { ...location },
  status: 'parsed',
  nodes,
});

const input = (
  source: readonly IcuRichTextEmptyBranchObservation[],
  target: readonly IcuRichTextEmptyBranchObservation[],
): IcuRichTextEmptyBranchInput => ({
  source,
  target,
});

describe('ICU rich text empty branch detection', () => {
  it('reuses the existing ICU depth and inventory node limits', () => {
    expect(ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxNestingDepth).toBe(
      ICU_RICH_TEXT_PARITY_LIMITS.maxNestingDepth,
    );
    expect(ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxNodesPerInventory).toBe(
      ICU_RICH_TEXT_PARITY_LIMITS.maxNodesPerInventory,
    );
    expect(ICU_RICH_TEXT_EMPTY_BRANCH_VERSION).toBe('1.0.0');
  });

  it('flags a retained tag in a select branch that loses literal content while surrounding text remains', () => {
    const result = compareIcuRichTextEmptyBranches(
      input(
        [
          obs('roleBanner', [
            select('role', [
              {
                selector: 'admin',
                children: [lit('Review '), tag('link', 'cta', [lit('settings')], tagSourceLoc)],
              },
              {
                selector: 'user',
                children: [lit('View '), tag('link', 'cta', [lit('profile')], tagSourceLoc)],
              },
            ]),
          ]),
        ],
        [
          obs(
            'roleBanner',
            [
              select('role', [
                {
                  selector: 'admin',
                  children: [lit('Examiner '), tag('link', 'cta', [], tagTargetLoc)],
                },
                {
                  selector: 'user',
                  children: [lit('Voir '), tag('link', 'cta', [lit('profil')], tagTargetLoc)],
                },
              ]),
            ],
            targetLoc,
          ),
        ],
      ),
    );

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'empty-retained-tag',
        messageId: 'roleBanner',
        branchPath: ['select:role=admin'],
        tagId: 'link',
        occurrence: 'cta',
        sourceLocation: tagSourceLoc,
        targetLocation: tagTargetLoc,
        sourceContent: {
          hasLiteral: true,
          hasPlaceholder: false,
          hasUnsupported: false,
          literalCount: 1,
          placeholderCount: 0,
          unsupportedCount: 0,
        },
        targetContent: {
          hasLiteral: false,
          hasPlaceholder: false,
          hasUnsupported: false,
          literalCount: 0,
          placeholderCount: 0,
          unsupportedCount: 0,
        },
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('settings');
    expect(JSON.stringify(result)).not.toContain('Examiner');
  });

  it('flags only the empty plural branch while ignoring a nonempty sibling branch', () => {
    const result = compareIcuRichTextEmptyBranches(
      input(
        [
          obs('items', [
            plural('count', [
              {
                selector: 'one',
                children: [tag('em', 'unit', [lit('item')], tagSourceLoc), lit(' ready')],
              },
              {
                selector: 'other',
                children: [
                  tag('em', 'unit', [pound(), lit(' items')], tagSourceLoc),
                  lit(' ready'),
                ],
              },
            ]),
          ]),
        ],
        [
          obs(
            'items',
            [
              plural('count', [
                {
                  selector: 'one',
                  children: [tag('em', 'unit', [], tagTargetLoc), lit(' prêt')],
                },
                {
                  selector: 'other',
                  children: [
                    tag('em', 'unit', [pound(), lit(' éléments')], tagTargetLoc),
                    lit(' prêts'),
                  ],
                },
              ]),
            ],
            targetLoc,
          ),
        ],
      ),
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'empty-retained-tag',
      messageId: 'items',
      branchPath: ['plural:count=one'],
      tagId: 'em',
      occurrence: 'unit',
    });
  });

  it('tracks surrounding text outside the selector when checking a branch', () => {
    const result = compareIcuRichTextEmptyBranches(
      input(
        [
          obs('nav', [
            lit('See '),
            select('section', [
              {
                selector: 'billing',
                children: [tag('link', 'dest', [lit('invoices')], tagSourceLoc)],
              },
              {
                selector: 'security',
                children: [tag('link', 'dest', [lit('audit logs')], tagSourceLoc)],
              },
            ]),
          ]),
        ],
        [
          obs(
            'nav',
            [
              lit('Voir '),
              select('section', [
                {
                  selector: 'billing',
                  children: [tag('link', 'dest', [], tagTargetLoc)],
                },
                {
                  selector: 'security',
                  children: [tag('link', 'dest', [lit('journaux')], tagTargetLoc)],
                },
              ]),
            ],
            targetLoc,
          ),
        ],
      ),
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'empty-retained-tag',
      branchPath: ['select:section=billing'],
      tagId: 'link',
      occurrence: 'dest',
    });
  });

  it('does not flag an empty tag when the entire surrounding message renders no text', () => {
    const result = compareIcuRichTextEmptyBranches(
      input(
        [
          obs('onlyTag', [
            select('mode', [
              {
                selector: 'a',
                children: [tag('link', 'one', [lit('Open')], tagSourceLoc)],
              },
            ]),
          ]),
        ],
        [
          obs(
            'onlyTag',
            [
              select('mode', [
                {
                  selector: 'a',
                  children: [tag('link', 'one', [lit('   \n\t  ')], tagTargetLoc)],
                },
              ]),
            ],
            targetLoc,
          ),
        ],
      ),
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('handles nested tags accurately without treating empty children as populated', () => {
    const innerSrc = { file: 'en.json', line: 10, column: 20 };
    const innerTgt = { file: 'fr.json', line: 14, column: 24 };
    const result = compareIcuRichTextEmptyBranches(
      input(
        [
          obs('nested', [
            select('kind', [
              {
                selector: 'bothEmpty',
                children: [
                  lit('Prefix '),
                  tag(
                    'strong',
                    'outer',
                    [tag('a', 'inner', [lit('Click')], innerSrc)],
                    tagSourceLoc,
                  ),
                ],
              },
              {
                selector: 'onlyInnerEmpty',
                children: [
                  tag(
                    'strong',
                    'outer',
                    [lit('Note: '), tag('a', 'inner', [lit('Details')], innerSrc)],
                    tagSourceLoc,
                  ),
                ],
              },
            ]),
          ]),
        ],
        [
          obs(
            'nested',
            [
              select('kind', [
                {
                  selector: 'bothEmpty',
                  children: [
                    lit('Préfixe '),
                    tag(
                      'strong',
                      'outer',
                      [tag('a', 'inner', [lit('  ')], innerTgt)],
                      tagTargetLoc,
                    ),
                  ],
                },
                {
                  selector: 'onlyInnerEmpty',
                  children: [
                    tag(
                      'strong',
                      'outer',
                      [lit('Note : '), tag('a', 'inner', [], innerTgt)],
                      tagTargetLoc,
                    ),
                  ],
                },
              ]),
            ],
            targetLoc,
          ),
        ],
      ),
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'empty-retained-tag',
        branchPath: ['select:kind=bothEmpty'],
        tagId: 'a',
        occurrence: 'inner',
        sourceLocation: innerSrc,
        targetLocation: innerTgt,
      }),
      expect.objectContaining({
        code: 'empty-retained-tag',
        branchPath: ['select:kind=bothEmpty'],
        tagId: 'strong',
        occurrence: 'outer',
        sourceLocation: tagSourceLoc,
        targetLocation: tagTargetLoc,
      }),
      expect.objectContaining({
        code: 'empty-retained-tag',
        branchPath: ['select:kind=onlyInnerEmpty'],
        tagId: 'a',
        occurrence: 'inner',
        sourceLocation: innerSrc,
        targetLocation: innerTgt,
      }),
    ]);
  });

  it('matches repeated tag names strictly by explicit occurrence even after sibling reordering', () => {
    const firstSrc = { file: 'en.json', line: 10, column: 5 };
    const secondSrc = { file: 'en.json', line: 10, column: 30 };
    const firstTgt = { file: 'fr.json', line: 14, column: 30 };
    const secondTgt = { file: 'fr.json', line: 14, column: 5 };
    const result = compareIcuRichTextEmptyBranches(
      input(
        [
          obs('links', [
            select('view', [
              {
                selector: 'full',
                children: [
                  tag('link', 'primary', [lit('Docs')], firstSrc),
                  lit(' and '),
                  tag('link', 'secondary', [lit('Support')], secondSrc),
                ],
              },
            ]),
          ]),
        ],
        [
          obs(
            'links',
            [
              select('view', [
                {
                  selector: 'full',
                  children: [
                    tag('link', 'secondary', [], secondTgt),
                    lit(' et '),
                    tag('link', 'primary', [lit('Documentation')], firstTgt),
                  ],
                },
              ]),
            ],
            targetLoc,
          ),
        ],
      ),
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'empty-retained-tag',
        messageId: 'links',
        branchPath: ['select:view=full'],
        tagId: 'link',
        occurrence: 'secondary',
        sourceLocation: secondSrc,
        targetLocation: secondTgt,
      }),
    ]);
  });

  it('flags placeholders moved outside a tag and tracks literal vs placeholder separately', () => {
    const result = compareIcuRichTextEmptyBranches(
      input(
        [
          obs('moved', [
            select('state', [
              {
                selector: 'active',
                children: [tag('link', 'user', [arg('name')], tagSourceLoc), lit(' joined')],
              },
              {
                selector: 'stillHasPlaceholder',
                children: [tag('link', 'user', [lit('User '), arg('name')], tagSourceLoc)],
              },
            ]),
          ]),
          obs('movedOnlyPlaceholder', [
            plural('count', [
              {
                selector: 'other',
                children: [tag('b', 'num', [pound()], tagSourceLoc)],
              },
            ]),
          ]),
        ],
        [
          obs(
            'moved',
            [
              select('state', [
                {
                  selector: 'active',
                  children: [tag('link', 'user', [], tagTargetLoc), arg('name'), lit(' a rejoint')],
                },
                {
                  selector: 'stillHasPlaceholder',
                  children: [tag('link', 'user', [arg('name')], tagTargetLoc)],
                },
              ]),
            ],
            targetLoc,
          ),
          obs(
            'movedOnlyPlaceholder',
            [
              plural('count', [
                {
                  selector: 'other',
                  children: [tag('b', 'num', [], tagTargetLoc), lit(' '), pound()],
                },
              ]),
            ],
            targetLoc,
          ),
        ],
      ),
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'empty-retained-tag',
        messageId: 'moved',
        branchPath: ['select:state=active'],
        tagId: 'link',
        occurrence: 'user',
        sourceLocation: tagSourceLoc,
        targetLocation: tagTargetLoc,
        sourceContent: {
          hasLiteral: false,
          hasPlaceholder: true,
          hasUnsupported: false,
          literalCount: 0,
          placeholderCount: 1,
          unsupportedCount: 0,
        },
        targetContent: {
          hasLiteral: false,
          hasPlaceholder: false,
          hasUnsupported: false,
          literalCount: 0,
          placeholderCount: 0,
          unsupportedCount: 0,
        },
      },
      {
        code: 'empty-retained-tag',
        messageId: 'movedOnlyPlaceholder',
        branchPath: ['plural:count=other'],
        tagId: 'b',
        occurrence: 'num',
        sourceLocation: tagSourceLoc,
        targetLocation: tagTargetLoc,
        sourceContent: {
          hasLiteral: false,
          hasPlaceholder: true,
          hasUnsupported: false,
          literalCount: 0,
          placeholderCount: 1,
          unsupportedCount: 0,
        },
        targetContent: {
          hasLiteral: false,
          hasPlaceholder: false,
          hasUnsupported: false,
          literalCount: 0,
          placeholderCount: 0,
          unsupportedCount: 0,
        },
      },
    ]);
  });

  it('treats whitespace-only children as empty and does not flag previously empty tags', () => {
    const result = compareIcuRichTextEmptyBranches(
      input(
        [
          obs('ws', [
            select('case', [
              {
                selector: 'wasPopulated',
                children: [lit('Go '), tag('link', 'a', [lit('here')], tagSourceLoc)],
              },
              {
                selector: 'wasWhitespace',
                children: [lit('Go '), tag('link', 'a', [lit(' \t\n\u00a0 ')], tagSourceLoc)],
              },
            ]),
          ]),
        ],
        [
          obs(
            'ws',
            [
              select('case', [
                {
                  selector: 'wasPopulated',
                  children: [lit('Aller '), tag('link', 'a', [lit(' \t\n\u00a0 ')], tagTargetLoc)],
                },
                {
                  selector: 'wasWhitespace',
                  children: [lit('Aller '), tag('link', 'a', [], tagTargetLoc)],
                },
              ]),
            ],
            targetLoc,
          ),
        ],
      ),
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'empty-retained-tag',
      branchPath: ['select:case=wasPopulated'],
      tagId: 'link',
      occurrence: 'a',
    });
  });

  it('marks unsupported nodes inconclusive while keeping proven findings in sibling tags', () => {
    const otherSrc = { file: 'en.json', line: 11, column: 2 };
    const otherTgt = { file: 'fr.json', line: 15, column: 2 };
    const result = compareIcuRichTextEmptyBranches(
      input(
        [
          obs('mixed', [
            select('kind', [
              {
                selector: 'targetUnsupported',
                children: [
                  lit('Keep '),
                  tag('link', 'u1', [lit('docs')], tagSourceLoc),
                  tag('b', 'p1', [lit('bold')], otherSrc),
                ],
              },
              {
                selector: 'sourceUnsupported',
                children: [lit('Keep '), tag('link', 'u2', [unsupported()], tagSourceLoc)],
              },
              {
                selector: 'surroundingUnsupported',
                children: [unsupported(), tag('link', 'u3', [lit('docs')], tagSourceLoc)],
              },
            ]),
          ]),
        ],
        [
          obs(
            'mixed',
            [
              select('kind', [
                {
                  selector: 'targetUnsupported',
                  children: [
                    lit('Garder '),
                    tag('link', 'u1', [lit('   '), unsupported()], tagTargetLoc),
                    tag('b', 'p1', [], otherTgt),
                  ],
                },
                {
                  selector: 'sourceUnsupported',
                  children: [lit('Garder '), tag('link', 'u2', [], tagTargetLoc)],
                },
                {
                  selector: 'surroundingUnsupported',
                  children: [unsupported(), tag('link', 'u3', [], tagTargetLoc)],
                },
              ]),
            ],
            targetLoc,
          ),
        ],
      ),
    );

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'unsupported-node',
        branchPath: ['select:kind=sourceUnsupported'],
        tagId: 'link',
        occurrence: 'u2',
      }),
      expect.objectContaining({
        code: 'unsupported-node',
        branchPath: ['select:kind=surroundingUnsupported'],
        tagId: 'link',
        occurrence: 'u3',
      }),
      expect.objectContaining({
        code: 'empty-retained-tag',
        branchPath: ['select:kind=targetUnsupported'],
        tagId: 'b',
        occurrence: 'p1',
      }),
      expect.objectContaining({
        code: 'unsupported-node',
        branchPath: ['select:kind=targetUnsupported'],
        tagId: 'link',
        occurrence: 'u1',
      }),
    ]);
  });

  it('reports ambiguous and unmatched occurrences, selectors, branches, and messages as inconclusive', () => {
    const result = compareIcuRichTextEmptyBranches(
      input(
        [
          obs('dupTag', [
            tag('link', 'same', [lit('A')], tagSourceLoc),
            tag('link', 'same', [lit('B')], tagSourceLoc),
          ]),
          obs('unmatchedTag', [tag('link', 'onlySrc', [lit('A')], tagSourceLoc)]),
          obs('unmatchedBranch', [select('s', [{ selector: 'one', children: [lit('One')] }])]),
          obs('missingTarget', [lit('Hello')]),
          { messageId: 'unavail', location: { ...sourceLoc }, status: 'unavailable' },
          { messageId: 'unsupp', location: { ...sourceLoc }, status: 'unsupported' },
        ],
        [
          obs('dupTag', [tag('link', 'same', [lit('A')], tagTargetLoc)], targetLoc),
          obs('unmatchedTag', [tag('link', 'onlyTgt', [lit('A')], tagTargetLoc)], targetLoc),
          obs(
            'unmatchedBranch',
            [select('s', [{ selector: 'other', children: [lit('Other')] }])],
            targetLoc,
          ),
          obs('missingSource', [lit('Bonjour')], targetLoc),
          obs('unavail', [lit('x')], targetLoc),
          obs('unsupp', [lit('y')], targetLoc),
        ],
      ),
    );

    expect(result.status).toBe('inconclusive');
    const codes = new Set(result.diagnostics.map((d) => d.code));
    expect(codes).toContain('ambiguous-tag-occurrence');
    expect(codes).toContain('unmatched-tag-occurrence');
    expect(codes).toContain('unmatched-branch');
    expect(codes).toContain('missing-message');
    expect(codes).toContain('missing-source-message');
    expect(codes).toContain('syntax-unavailable');
    expect(codes).toContain('unsupported-syntax');
  });

  it('rejects malformed inputs, extra fields, pound outside plural, and oversized trees without mutating inputs', () => {
    expect(() =>
      compareIcuRichTextEmptyBranches(
        input([obs('badPound', [pound()])], [obs('badPound', [pound()], targetLoc)]),
      ),
    ).toThrow('invalid input');

    expect(() =>
      compareIcuRichTextEmptyBranches({
        source: [],
        target: [],
        rawText: 'forbidden',
      } as unknown as IcuRichTextEmptyBranchInput),
    ).toThrow('invalid input');

    const sharedLoc = { file: 'en.json', line: 1 };
    expect(() =>
      compareIcuRichTextEmptyBranches(
        input(
          [obs('a', [lit('x', sharedLoc)], sourceLoc), obs('b', [lit('y', sharedLoc)], sourceLoc)],
          [],
        ),
      ),
    ).toThrow('invalid input');

    const sparse = [] as IcuRichTextEmptyBranchNode[];
    sparse[1] = lit('hi');
    expect(() => compareIcuRichTextEmptyBranches(input([obs('s', sparse)], []))).toThrow(
      'invalid input',
    );

    let deep: IcuRichTextEmptyBranchNode = lit('leaf');
    for (let i = 0; i <= ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxNestingDepth; i++) {
      deep = tag('t', `o${i}`, [deep]);
    }
    expect(() => compareIcuRichTextEmptyBranches(input([obs('deep', [deep])], []))).toThrow(
      'resource limit',
    );
  });
});
