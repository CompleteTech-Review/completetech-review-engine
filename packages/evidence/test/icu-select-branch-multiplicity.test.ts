import { describe, expect, it } from 'vitest';
import { compareIcuSelectBranchMultiplicity } from '../src/icu-select-branch-multiplicity.js';
import type {
  FormatJsArgument,
  FormatJsMessageObservation,
} from '../src/formatjs-placeholder-parity.js';

const loc = (file: string, line = 1, column = 2) => ({ file, line, column });
const parsed = (
  id: string,
  args: FormatJsArgument[],
  file = 'messages/en.json',
  line = 1,
): FormatJsMessageObservation => ({
  id,
  location: loc(file, line),
  status: 'parsed',
  arguments: args,
});
const select = (
  branches: NonNullable<FormatJsArgument['branches']>,
  name = 'kind',
): FormatJsArgument => ({
  name,
  kind: 'select',
  branches,
});
const branch = (selector: string, ...args: FormatJsArgument[]) => ({ selector, arguments: args });
const arg = (name: string, kind = 'argument'): FormatJsArgument => ({ name, kind });

describe('ICU select branch multiplicity', () => {
  it('detects two branches trading one repeated argument while the total count stays unchanged', () => {
    const result = compareIcuSelectBranchMultiplicity({
      source: parsed('trade', [
        select([branch('admin', arg('name'), arg('name')), branch('other', arg('name'))]),
      ]),
      target: parsed(
        'trade',
        [select([branch('admin', arg('name')), branch('other', arg('name'), arg('name'))])],
        'messages/fr.json',
        12,
      ),
    });

    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [
        {
          code: 'branch-multiplicity-changed',
          messageId: 'trade',
          selectorPath: ['select:kind'],
          selector: 'admin',
          sourceLocation: loc('messages/en.json', 1),
          targetLocation: loc('messages/fr.json', 12),
          argument: 'name',
          kind: 'argument',
          sourceCount: 2,
          targetCount: 1,
          totalCount: 3,
        },
        {
          code: 'branch-multiplicity-changed',
          messageId: 'trade',
          selectorPath: ['select:kind'],
          selector: 'other',
          sourceLocation: loc('messages/en.json', 1),
          targetLocation: loc('messages/fr.json', 12),
          argument: 'name',
          kind: 'argument',
          sourceCount: 1,
          targetCount: 2,
          totalCount: 3,
        },
      ],
    });
  });

  it('ignores branch order and ordinary word order when per-branch counts are unchanged', () => {
    const source = parsed('stable', [
      select([
        branch('admin', arg('user'), arg('count', 'number'), arg('user')),
        branch('guest', arg('user'), arg('site')),
        branch('other', arg('site'), arg('count', 'number')),
      ]),
    ]);
    const target = parsed(
      'stable',
      [
        select([
          branch('other', arg('count', 'number'), arg('site')),
          branch('guest', arg('site'), arg('user')),
          branch('admin', arg('count', 'number'), arg('user'), arg('user')),
        ]),
      ],
      'messages/de.json',
    );

    expect(compareIcuSelectBranchMultiplicity({ source, target })).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [],
    });
  });

  it('counts the same argument name separately by kind across literal and other branches', () => {
    const result = compareIcuSelectBranchMultiplicity({
      source: parsed('kinds', [
        select([
          branch('alpha', arg('x', 'number'), arg('x', 'date')),
          branch('other', arg('x', 'number'), arg('x', 'date')),
        ]),
      ]),
      target: parsed(
        'kinds',
        [
          select([
            branch('alpha', arg('x', 'number'), arg('x', 'number')),
            branch('other', arg('x', 'date'), arg('x', 'date')),
          ]),
        ],
        'messages/es.json',
        5,
      ),
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'branch-multiplicity-changed',
        messageId: 'kinds',
        selectorPath: ['select:kind'],
        selector: 'alpha',
        sourceLocation: loc('messages/en.json', 1),
        targetLocation: loc('messages/es.json', 5),
        argument: 'x',
        kind: 'date',
        sourceCount: 1,
        targetCount: 0,
        totalCount: 2,
      },
      {
        code: 'branch-multiplicity-changed',
        messageId: 'kinds',
        selectorPath: ['select:kind'],
        selector: 'alpha',
        sourceLocation: loc('messages/en.json', 1),
        targetLocation: loc('messages/es.json', 5),
        argument: 'x',
        kind: 'number',
        sourceCount: 1,
        targetCount: 2,
        totalCount: 2,
      },
      {
        code: 'branch-multiplicity-changed',
        messageId: 'kinds',
        selectorPath: ['select:kind'],
        selector: 'other',
        sourceLocation: loc('messages/en.json', 1),
        targetLocation: loc('messages/es.json', 5),
        argument: 'x',
        kind: 'date',
        sourceCount: 1,
        targetCount: 2,
        totalCount: 2,
      },
      {
        code: 'branch-multiplicity-changed',
        messageId: 'kinds',
        selectorPath: ['select:kind'],
        selector: 'other',
        sourceLocation: loc('messages/en.json', 1),
        targetLocation: loc('messages/es.json', 5),
        argument: 'x',
        kind: 'number',
        sourceCount: 1,
        targetCount: 0,
        totalCount: 2,
      },
    ]);
  });

  it('matches nested select paths independently of branch ordering', () => {
    const source = parsed('nested', [
      select([
        branch(
          'admin',
          select(
            [branch('on', arg('token'), arg('token')), branch('other', arg('token'))],
            'state',
          ),
        ),
        branch('other'),
      ]),
    ]);
    const target = parsed(
      'nested',
      [
        select([
          branch('other'),
          branch(
            'admin',
            select(
              [branch('other', arg('token'), arg('token')), branch('on', arg('token'))],
              'state',
            ),
          ),
        ]),
      ],
      'messages/it.json',
      8,
    );

    const result = compareIcuSelectBranchMultiplicity({ source, target });
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'branch-multiplicity-changed',
        messageId: 'nested',
        selectorPath: ['select:kind=admin', 'select:state'],
        selector: 'on',
        sourceLocation: loc('messages/en.json', 1),
        targetLocation: loc('messages/it.json', 8),
        argument: 'token',
        kind: 'argument',
        sourceCount: 2,
        targetCount: 1,
        totalCount: 3,
      },
      {
        code: 'branch-multiplicity-changed',
        messageId: 'nested',
        selectorPath: ['select:kind=admin', 'select:state'],
        selector: 'other',
        sourceLocation: loc('messages/en.json', 1),
        targetLocation: loc('messages/it.json', 8),
        argument: 'token',
        kind: 'argument',
        sourceCount: 1,
        targetCount: 2,
        totalCount: 3,
      },
    ]);
  });

  it('does not report changes when the total count across the whole message changed', () => {
    const result = compareIcuSelectBranchMultiplicity({
      source: parsed('total-changed', [
        select([branch('admin', arg('name')), branch('other', arg('name'))]),
      ]),
      target: parsed('total-changed', [
        select([branch('admin', arg('name'), arg('name')), branch('other', arg('name'))]),
      ]),
    });

    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [],
    });
  });

  it('reports unsupported syntax explicitly as inconclusive', () => {
    const unsupportedStatus: FormatJsMessageObservation = {
      id: 'bad-parse',
      location: loc('messages/en.json', 3),
      status: 'unsupported',
    };
    const valid = parsed('bad-parse', [select([branch('other', arg('x'))])], 'messages/fr.json', 4);
    expect(
      compareIcuSelectBranchMultiplicity({ source: unsupportedStatus, target: valid }),
    ).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'unsupported-syntax',
          messageId: 'bad-parse',
          sourceLocation: loc('messages/en.json', 3),
          targetLocation: loc('messages/fr.json', 4),
          reason: 'unsupported-parse',
        },
      ],
    });

    const unsupportedKind = parsed('bad-kind', [
      select([branch('other', { name: 'tag', kind: 'tag' })]),
    ]);
    expect(
      compareIcuSelectBranchMultiplicity({
        source: unsupportedKind,
        target: parsed('bad-kind', [select([branch('other', arg('tag'))])], 'messages/fr.json', 7),
      }),
    ).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'unsupported-syntax',
          messageId: 'bad-kind',
          sourceLocation: loc('messages/en.json', 1),
          targetLocation: loc('messages/fr.json', 7),
          reason: 'unsupported-argument-tree',
        },
      ],
    });
  });

  it('marks unavailable parses inconclusive without emitting multiplicity guesses', () => {
    const result = compareIcuSelectBranchMultiplicity({
      source: { id: 'missing', location: loc('messages/en.json', 2), status: 'unavailable' },
      target: parsed('missing', [select([branch('other', arg('x'))])], 'messages/fr.json', 9),
    });

    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'syntax-unavailable',
          messageId: 'missing',
          sourceLocation: loc('messages/en.json', 2),
          targetLocation: loc('messages/fr.json', 9),
          reason: 'parse-unavailable',
        },
      ],
    });
  });

  it('marks ambiguous repeated select nodes inconclusive', () => {
    const result = compareIcuSelectBranchMultiplicity({
      source: parsed('dup-select', [
        select([branch('a', arg('x')), branch('other', arg('x'))], 'mode'),
        select([branch('a', arg('x')), branch('other')], 'mode'),
      ]),
      target: parsed(
        'dup-select',
        [
          select([branch('a'), branch('other', arg('x'), arg('x'))], 'mode'),
          select([branch('a', arg('x')), branch('other')], 'mode'),
        ],
        'messages/fr.json',
        10,
      ),
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'uncertain-comparison',
        messageId: 'dup-select',
        selectorPath: ['select:mode'],
        sourceLocation: loc('messages/en.json', 1),
        targetLocation: loc('messages/fr.json', 10),
        reason: 'duplicate-select-node',
      },
    ]);
  });

  it('marks duplicate selector labels inconclusive', () => {
    const result = compareIcuSelectBranchMultiplicity({
      source: parsed('dup-branch', [
        select([branch('a', arg('x')), branch('a', arg('x')), branch('other')]),
      ]),
      target: parsed('dup-branch', [select([branch('a', arg('x'), arg('x')), branch('other')])]),
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'uncertain-comparison',
        selectorPath: ['select:kind'],
        reason: 'duplicate-select-branch',
      }),
    );
  });

  it('marks changed message-wide argument sets inconclusive', () => {
    const result = compareIcuSelectBranchMultiplicity({
      source: parsed('set-change', [select([branch('a', arg('x')), branch('other')])]),
      target: parsed('set-change', [select([branch('a', arg('y')), branch('other')])]),
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'uncertain-comparison',
        messageId: 'set-change',
        sourceLocation: loc('messages/en.json', 1),
        targetLocation: loc('messages/en.json', 1),
        reason: 'message-argument-set-changed',
      },
    ]);
  });

  it('does not pair locale-specific plural or selectordinal categories', () => {
    const plural = (selector: string, ...args: FormatJsArgument[]): FormatJsArgument => ({
      name: 'count',
      kind: 'plural',
      branches: [branch(selector, ...args)],
    });
    const result = compareIcuSelectBranchMultiplicity({
      source: parsed('plural', [
        plural('one', select([branch('a', arg('x')), branch('other', arg('x'))])),
      ]),
      target: parsed('plural', [
        plural('few', select([branch('a', arg('x'), arg('x')), branch('other')])),
      ]),
    });

    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [],
    });
  });

  it('marks unmatched select structures inconclusive', () => {
    const result = compareIcuSelectBranchMultiplicity({
      source: parsed('unmatched', [
        select([branch('a', arg('x')), branch('b', arg('x')), branch('other')]),
      ]),
      target: parsed('unmatched', [select([branch('a', arg('x'), arg('x')), branch('other')])]),
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'uncertain-comparison',
        selectorPath: ['select:kind'],
        reason: 'unmatched-select-structure',
      }),
    );
  });

  it('enforces input validity and resource bounds', () => {
    expect(() =>
      compareIcuSelectBranchMultiplicity({
        source: parsed('a', []),
        target: parsed('b', []),
      }),
    ).toThrow('invalid input');

    const many = Array.from({ length: 1001 }, () => arg('x'));
    expect(() =>
      compareIcuSelectBranchMultiplicity({
        source: parsed('large', many),
        target: parsed('large', many),
      }),
    ).toThrow('resource limit');
  });

  it('does not include translated text in diagnostics', () => {
    const result = compareIcuSelectBranchMultiplicity({
      source: parsed('no-text', [
        select([branch('admin', arg('name'), arg('name')), branch('other', arg('name'))]),
      ]),
      target: parsed(
        'no-text',
        [select([branch('admin', arg('name')), branch('other', arg('name'), arg('name'))])],
        'messages/fr.json',
      ),
    });

    for (const diagnostic of result.diagnostics) {
      expect(Object.keys(diagnostic).sort()).toEqual([
        'argument',
        'code',
        'kind',
        'messageId',
        'selector',
        'selectorPath',
        'sourceCount',
        'sourceLocation',
        'targetCount',
        'targetLocation',
        'totalCount',
      ]);
    }
  });
});
