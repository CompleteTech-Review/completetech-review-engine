import { describe, expect, it } from 'vitest';
import { compareIcuSelectUnreachableLiterals } from '../src/icu-select-unreachable-literals.js';
import type { FormatJsMessageObservation } from '../src/formatjs-placeholder-parity.js';

const obs = (id: string, args: NonNullable<FormatJsMessageObservation['arguments']>) => ({
  id,
  location: { file: 'messages.json', line: 1, column: 1 },
  status: 'parsed' as const,
  arguments: args,
});
const branch = (
  selector: string,
  args: NonNullable<FormatJsMessageObservation['arguments']> = [],
) => ({
  selector,
  arguments: args,
});
const select = (
  name: string,
  branches: NonNullable<FormatJsMessageObservation['arguments']>[number]['branches'],
) => ({ name, kind: 'select', branches: branches! });
const domain = (messageId: string, argument: string, values: string[]) => ({
  messageId,
  argument,
  closed: true,
  values,
});
const input = (
  sourceArgs: NonNullable<FormatJsMessageObservation['arguments']>,
  targetArgs: NonNullable<FormatJsMessageObservation['arguments']>,
  domains = [domain('notice', 'audience', ['admin', 'guest'])],
) => ({
  targetLocale: 'fr-FR',
  source: [obs('notice', sourceArgs)],
  target: [obs('notice', targetArgs)],
  domains,
});

describe('ICU select unreachable literals', () => {
  it('reports retained misspelled target branches as unreachable', () => {
    const result = compareIcuSelectUnreachableLiterals(
      input(
        [select('audience', [branch('admin'), branch('other')])],
        [select('audience', [branch('admn'), branch('other')])],
      ),
    );
    expect(result.diagnostics.map(({ code, selector }) => [code, selector])).toEqual([
      ['literal-falls-through-to-other', 'admin'],
      ['unreachable-select-branch', 'admn'],
    ]);
  });

  it('reports an in-domain literal that loses its explicit target translation and uses other', () => {
    const result = compareIcuSelectUnreachableLiterals(
      input(
        [select('audience', [branch('admin'), branch('other')])],
        [select('audience', [branch('other')])],
      ),
    );
    expect(result.diagnostics.map(({ code, selector }) => [code, selector])).toEqual([
      ['literal-falls-through-to-other', 'admin'],
    ]);
  });

  it('does not call a valid intentional other fallback a regression without source specialization', () => {
    const result = compareIcuSelectUnreachableLiterals(
      input([select('audience', [branch('other')])], [select('audience', [branch('other')])]),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('accepts domain additions and checks nested selections and sibling name reuse by path', () => {
    const result = compareIcuSelectUnreachableLiterals(
      input(
        [
          select('audience', [
            branch('admin', [select('audience', [branch('guest'), branch('other')])]),
            branch('guest', [select('audience', [branch('admin'), branch('other')])]),
            branch('other'),
          ]),
        ],
        [
          select('audience', [
            branch('admin', [select('audience', [branch('other')])]),
            branch('guest', [select('audience', [branch('admin'), branch('other')])]),
            branch('other'),
          ]),
        ],
        [domain('notice', 'audience', ['admin', 'guest', 'member'])],
      ),
    );
    expect(
      result.diagnostics.map(({ code, selectorPath, selector }) => [code, selectorPath, selector]),
    ).toEqual([['literal-falls-through-to-other', ['audience', 'admin', 'audience'], 'guest']]);
  });

  it('returns unavailable for open or ambiguous domain mappings', () => {
    const args = [select('audience', [branch('bogus'), branch('other')])];
    const open = compareIcuSelectUnreachableLiterals(
      input(args, args, [
        {
          messageId: 'notice',
          argument: 'audience',
          closed: false,
          values: [],
        },
      ]),
    );
    expect(open.status).toBe('inconclusive');
    const ambiguous = compareIcuSelectUnreachableLiterals(
      input(args, args, [
        domain('notice', 'audience', ['admin']),
        domain('notice', 'audience', ['guest']),
      ]),
    );
    expect(ambiguous.status).toBe('inconclusive');
  });

  it('rejects malformed domains and sorts results independently of input order', () => {
    expect(() =>
      compareIcuSelectUnreachableLiterals(
        input(
          [],
          [],
          [
            {
              messageId: 'notice',
              argument: 'audience',
              closed: true,
              values: ['admin', 1] as unknown as string[],
            },
          ],
        ),
      ),
    ).toThrow();
    const selectA = select('audience', [branch('zebra'), branch('aardvark'), branch('other')]);
    const a = compareIcuSelectUnreachableLiterals(input([], [selectA]));
    const b = compareIcuSelectUnreachableLiterals(
      input([], [select('audience', [...selectA.branches].reverse())]),
    );
    expect(a.diagnostics).toEqual(b.diagnostics);
    expect(a.diagnostics.map(({ selector }) => selector)).toEqual(['aardvark', 'zebra']);
  });
});
