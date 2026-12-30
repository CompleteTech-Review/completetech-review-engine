import { describe, expect, it } from 'vitest';
import { compareIcuBranchArguments } from '../src/icu-branch-arguments.js';
import type {
  FormatJsArgument,
  FormatJsMessageObservation,
} from '../src/formatjs-placeholder-parity.js';

const loc = (file: string, line = 1) => ({ file, line, column: 2 });
const parsed = (
  id: string,
  args: FormatJsArgument[],
  file = 'messages/en.json',
): FormatJsMessageObservation => ({
  id,
  location: loc(file),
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

describe('ICU select branch argument placement', () => {
  it('flags swapped arguments while preserving the message-wide argument set', () => {
    const result = compareIcuBranchArguments({
      source: parsed('notice', [
        select([branch('one', arg('first')), branch('other', arg('second'))]),
      ]),
      target: parsed(
        'notice',
        [select([branch('one', arg('second')), branch('other', arg('first'))])],
        'messages/fr.json',
      ),
    });
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'misplaced-argument',
        messageId: 'notice',
        selectorPath: ['select:kind'],
        targetSelector: 'one',
        targetLocation: loc('messages/fr.json'),
        argument: 'second',
        kind: 'argument',
      },
      {
        code: 'misplaced-argument',
        messageId: 'notice',
        selectorPath: ['select:kind'],
        targetSelector: 'other',
        targetLocation: loc('messages/fr.json'),
        argument: 'first',
        kind: 'argument',
      },
    ]);
  });

  it('ignores harmless reordering and repeated names in distinct branches', () => {
    const source = parsed('notice', [
      select([branch('one', arg('shared'), arg('a')), branch('other', arg('shared'), arg('b'))]),
    ]);
    const target = parsed('notice', [
      select([
        branch('other', arg('b'), arg('shared'), arg('shared')),
        branch('one', arg('a'), arg('shared')),
      ]),
    ]);
    expect(compareIcuBranchArguments({ source, target }).diagnostics).toEqual([]);
  });

  it('checks the argument kind when the same name appears in different branches', () => {
    const result = compareIcuBranchArguments({
      source: parsed('kind-swap', [
        select([branch('one', arg('x', 'number')), branch('other', arg('x', 'date'))]),
      ]),
      target: parsed('kind-swap', [
        select([branch('one', arg('x', 'date')), branch('other', arg('x', 'number'))]),
      ]),
    });

    expect(result.diagnostics).toMatchObject([
      { code: 'misplaced-argument', targetSelector: 'one', argument: 'x', kind: 'date' },
      { code: 'misplaced-argument', targetSelector: 'other', argument: 'x', kind: 'number' },
    ]);
  });

  it('detects a move when the argument has several source branches', () => {
    const result = compareIcuBranchArguments({
      source: parsed('multiple-origins', [
        select([branch('one', arg('x')), branch('few', arg('x')), branch('other')]),
      ]),
      target: parsed('multiple-origins', [
        select([branch('one'), branch('few'), branch('other', arg('x'))]),
      ]),
    });

    expect(result.diagnostics).toMatchObject([
      { code: 'misplaced-argument', targetSelector: 'other', argument: 'x', kind: 'argument' },
    ]);
  });

  it('compares nested arguments in their enclosing select branches', () => {
    const nested = (name: string) => select([branch('yes', arg(name)), branch('no')], 'enabled');
    const result = compareIcuBranchArguments({
      source: parsed('nested-outer-move', [
        select([branch('one', nested('x')), branch('other', nested('y'))]),
      ]),
      target: parsed('nested-outer-move', [
        select([branch('one', nested('y')), branch('other', nested('x'))]),
      ]),
    });

    expect(result.diagnostics).toMatchObject([
      {
        code: 'misplaced-argument',
        selectorPath: ['select:kind'],
        targetSelector: 'one',
        argument: 'y',
      },
      {
        code: 'misplaced-argument',
        selectorPath: ['select:kind'],
        targetSelector: 'other',
        argument: 'x',
      },
    ]);
  });

  it('finds a move within a matched nested selector path', () => {
    const source = parsed('nested', [
      select([
        branch(
          'admin',
          select([branch('yes', arg('left')), branch('no', arg('right'))], 'confirmed'),
        ),
        branch('other'),
      ]),
    ]);
    const target = parsed(
      'nested',
      [
        select([
          branch(
            'admin',
            select([branch('yes', arg('right')), branch('no', arg('left'))], 'confirmed'),
          ),
          branch('other'),
        ]),
      ],
      'messages/fr.json',
    );
    expect(compareIcuBranchArguments({ source, target }).diagnostics).toMatchObject([
      {
        code: 'misplaced-argument',
        selectorPath: ['select:kind=admin', 'select:confirmed'],
        targetSelector: 'no',
        argument: 'left',
      },
      {
        code: 'misplaced-argument',
        selectorPath: ['select:kind=admin', 'select:confirmed'],
        targetSelector: 'yes',
        argument: 'right',
      },
    ]);
  });

  it('does not report an argument as moved when it remains nested in its source branch', () => {
    const source = parsed('nested-presence', [
      select([
        branch('male', arg('name')),
        branch('female', select([branch('a', arg('name')), branch('b')], 'status')),
      ]),
    ]);
    const target = parsed('nested-presence', [
      select([
        branch('male'),
        branch('female', arg('name'), select([branch('a'), branch('b')], 'status')),
      ]),
    ]);

    expect(compareIcuBranchArguments({ source, target }).diagnostics).toEqual([]);
  });

  it('keeps repeated argument names harmless when one occurrence remains nested', () => {
    const source = parsed('nested-repeat', [
      select([
        branch('one', arg('x')),
        branch('other', select([branch('a'), branch('b')], 'nested')),
      ]),
    ]);
    const target = parsed('nested-repeat', [
      select([
        branch('one', select([branch('a', arg('x')), branch('b')], 'nested')),
        branch('other', arg('x'), select([branch('a'), branch('b')], 'nested')),
      ]),
    ]);

    expect(compareIcuBranchArguments({ source, target }).diagnostics).toEqual([]);
  });

  it('does not compare locale-specific plural categories as select keys', () => {
    const source = parsed('plural', [
      {
        name: 'count',
        kind: 'plural',
        branches: [branch('one', arg('x')), branch('other', arg('y'))],
      },
    ]);
    const target = parsed('plural', [
      {
        name: 'count',
        kind: 'plural',
        branches: [branch('few', arg('x')), branch('other', arg('y'))],
      },
    ]);
    expect(compareIcuBranchArguments({ source, target }).diagnostics).toEqual([]);
  });

  it('marks duplicate select labels inconclusive', () => {
    const source = parsed('duplicate', [
      select([branch('one', arg('a')), branch('one', arg('b'))]),
    ]);
    const target = parsed('duplicate', [
      select([branch('one', arg('a')), branch('other', arg('b'))]),
    ]);
    expect(compareIcuBranchArguments({ source, target })).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'uncertain-comparison', reason: 'duplicate-select-branch' }],
    });
  });

  it('keeps duplicate-label uncertainty when the select path moved', () => {
    const result = compareIcuBranchArguments({
      source: parsed('moved-duplicate', [
        select([
          branch('one', select([branch('p', arg('x')), branch('p', arg('y'))], 'inner')),
          branch('other'),
        ]),
      ]),
      target: parsed('moved-duplicate', [
        select([
          branch('one'),
          branch('other', select([branch('p', arg('x')), branch('q', arg('y'))], 'inner')),
        ]),
      ]),
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'uncertain-comparison', reason: 'duplicate-select-branch' }),
    );
  });

  it('keeps unavailable parses explicit and emits no placement guess', () => {
    const source: FormatJsMessageObservation = {
      id: 'unavailable',
      location: loc('messages/en.json'),
      status: 'unavailable',
    };
    const target = parsed('unavailable', [select([branch('one', arg('a'))])], 'messages/fr.json');
    expect(compareIcuBranchArguments({ source, target })).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'syntax-unavailable',
          messageId: 'unavailable',
          targetLocation: loc('messages/fr.json'),
        },
      ],
    });
  });

  it('marks comparisons inconclusive when the message-wide argument set changed', () => {
    const source = parsed('changed', [
      select([branch('one', arg('a')), branch('other', arg('b'))]),
    ]);
    const target = parsed('changed', [
      select([branch('one', arg('a')), branch('other', arg('c'))]),
    ]);
    expect(compareIcuBranchArguments({ source, target })).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'uncertain-comparison', reason: 'message-argument-set-changed' }],
    });
  });
});
