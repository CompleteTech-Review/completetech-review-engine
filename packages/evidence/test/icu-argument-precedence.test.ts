import { describe, expect, it } from 'vitest';
import { compareIcuArgumentPrecedence } from '../src/icu-argument-precedence.js';
import type {
  FormatJsArgument,
  FormatJsMessageObservation,
} from '../src/formatjs-placeholder-parity.js';

const parsed = (
  id: string,
  args: FormatJsArgument[],
  file = 'en.json',
): FormatJsMessageObservation => ({
  id,
  location: { file, line: 1, column: 1 },
  status: 'parsed',
  arguments: args,
});
const arg = (name: string): FormatJsArgument => ({ name, kind: 'argument' });
const branch = (selector: string, ...arguments_: FormatJsArgument[]) => ({
  selector,
  arguments: arguments_,
});
const select = (
  name: string,
  ...branches: NonNullable<FormatJsArgument['branches']>[number][]
): FormatJsArgument => ({
  name,
  kind: 'select',
  branches,
});
const base = (source: FormatJsMessageObservation, target: FormatJsMessageObservation) => ({
  targetLocale: 'fr-FR',
  source: [source],
  target: [target],
  requiredMessageIds: ['m'],
  sourceComplete: true,
  targetComplete: true,
  contracts: [{ messageId: 'm', precedence: [['first', 'second'] as const] }],
});

describe('ICU argument precedence', () => {
  it('reports a reversal in one matching nested branch and permits ordering elsewhere', () => {
    const source = parsed('m', [
      select(
        'mode',
        branch('x', arg('first'), arg('second'), arg('elsewhereA'), arg('elsewhereB')),
        branch('y', arg('first'), arg('second'), arg('elsewhereB'), arg('elsewhereA')),
      ),
    ]);
    const target = parsed(
      'm',
      [
        select(
          'mode',
          branch('y', arg('first'), arg('second'), arg('elsewhereB'), arg('elsewhereA')),
          branch('x', arg('second'), arg('first')),
        ),
      ],
      'fr.json',
    );
    expect(compareIcuArgumentPrecedence(base(source, target)).diagnostics).toMatchObject([
      {
        code: 'reversed-order',
        messageId: 'm',
        locale: 'fr-FR',
        selectorPath: ['mode=x'],
        before: 'first',
        after: 'second',
      },
    ]);
  });

  it('checks nested plural/select paths and ignores adjacent markup arguments', () => {
    const source = parsed('m', [
      {
        name: 'n',
        kind: 'plural',
        branches: [
          branch(
            'one',
            select(
              'kind',
              branch('a', arg('first'), { name: 'tag', kind: 'select' }, arg('second')),
            ),
          ),
          branch('other', arg('first'), arg('second')),
        ],
      },
    ]);
    const target = parsed('m', [
      {
        name: 'n',
        kind: 'plural',
        branches: [
          branch(
            'one',
            select(
              'kind',
              branch('a', arg('second'), { name: 'tag', kind: 'select' }, arg('first')),
            ),
          ),
          branch('other', arg('first'), arg('second')),
        ],
      },
    ]);
    const result = compareIcuArgumentPrecedence(base(source, target));
    expect(result.diagnostics).toMatchObject([
      { code: 'reversed-order', selectorPath: ['n=one', 'kind=a'] },
    ]);
  });

  it('uses an exact locale override and does not apply default pairs for that locale', () => {
    const initial = base(
      parsed('m', [arg('first'), arg('second')]),
      parsed('m', [arg('second'), arg('first')], 'fr.json'),
    );
    const input = {
      ...initial,
      contracts: [
        { ...initial.contracts[0]!, localeOverrides: { 'fr-FR': [['second', 'first'] as const] } },
      ],
    };
    expect(compareIcuArgumentPrecedence(input).diagnostics).toEqual([]);
  });

  it('reports a missing declared argument on an otherwise reachable branch', () => {
    const result = compareIcuArgumentPrecedence(
      base(
        parsed('m', [select('mode', branch('x', arg('first'), arg('second')))]),
        parsed('m', [select('mode', branch('x', arg('first')))], 'fr.json'),
      ),
    );
    expect(result.diagnostics).toMatchObject([
      { code: 'missing-argument', messageId: 'm', locale: 'fr-FR', selectorPath: ['mode=x'] },
    ]);
  });

  it('distinguishes missing, repeated ambiguous, and changed branch coverage', () => {
    const input = base(
      parsed('m', [
        select(
          'mode',
          branch('x', arg('first'), arg('second')),
          branch('y', arg('first'), arg('second')),
        ),
      ]),
      parsed(
        'm',
        [
          select(
            'mode',
            branch('x', arg('first'), arg('first'), arg('second')),
            branch('z', arg('first'), arg('second')),
          ),
        ],
        'fr.json',
      ),
    );
    expect(
      compareIcuArgumentPrecedence(input)
        .diagnostics.map(({ code }) => code)
        .sort(),
    ).toEqual(
      ['ambiguous-occurrence', 'branch-coverage-changed', 'branch-coverage-changed'].sort(),
    );
  });

  it('scopes output to message, locale and branch and rejects mismatched selectors as coverage changes', () => {
    const result = compareIcuArgumentPrecedence(
      base(
        parsed('m', [select('mode', branch('x', arg('first'), arg('second')))]),
        parsed('m', [select('otherMode', branch('x', arg('first'), arg('second')))], 'fr.json'),
      ),
    );
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'branch-coverage-changed',
        messageId: 'm',
        locale: 'fr-FR',
        selectorPath: ['mode=x'],
      }),
    );
    expect(JSON.stringify(result)).not.toContain('en.json');
  });
});
