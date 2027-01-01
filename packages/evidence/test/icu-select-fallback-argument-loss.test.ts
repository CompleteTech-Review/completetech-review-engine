import { describe, expect, it } from 'vitest';
import { compareIcuSelectFallbackArgumentLoss } from '../src/icu-select-fallback-argument-loss.js';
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
) => ({ selector, arguments: args });
const select = (
  name: string,
  branches: NonNullable<FormatJsMessageObservation['arguments']>[number]['branches'],
) => ({ name, kind: 'select', branches: branches! });
const input = (
  sourceArgs: NonNullable<FormatJsMessageObservation['arguments']>,
  targetArgs: NonNullable<FormatJsMessageObservation['arguments']>,
) => ({
  targetLocale: 'fr-FR',
  source: [obs('notice', sourceArgs)],
  target: [obs('notice', targetArgs)],
});

describe('ICU select fallback argument loss', () => {
  it('finds a value lost when a former fallback input becomes explicit', () => {
    const result = compareIcuSelectFallbackArgumentLoss(
      input(
        [select('audience', [branch('other', [{ name: 'greeting', kind: 'argument' }])])],
        [
          select('audience', [
            branch('admin'),
            branch('other', [{ name: 'greeting', kind: 'argument' }]),
          ]),
        ],
      ),
    );
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'missing-reachable-argument',
        argument: 'greeting',
        selectors: { audience: 'admin' },
      }),
    );
  });

  it('finds the reverse regression after an explicit key is deleted', () => {
    const result = compareIcuSelectFallbackArgumentLoss(
      input(
        [
          select('audience', [
            branch('admin', [{ name: 'adminName', kind: 'argument' }]),
            branch('other'),
          ]),
        ],
        [select('audience', [branch('other')])],
      ),
    );
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'missing-reachable-argument',
        argument: 'adminName',
        selectors: { audience: 'admin' },
      }),
    );
  });

  it('keeps an unchanged fallback clean and ignores option ordering', () => {
    const args = [
      select('audience', [
        branch('admin', [{ name: 'adminName', kind: 'argument' }]),
        branch('other', [{ name: 'genericName', kind: 'argument' }]),
      ]),
    ];
    const result = compareIcuSelectFallbackArgumentLoss(
      input(args, [select('audience', [...args[0]!.branches].reverse())]),
    );
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('resolves nested paths independently and compares sibling reachable arguments', () => {
    const result = compareIcuSelectFallbackArgumentLoss(
      input(
        [
          select('audience', [
            branch('admin', [
              select('tone', [
                branch('warm', [{ name: 'salutation', kind: 'argument' }]),
                branch('other'),
              ]),
            ]),
            branch('other'),
          ]),
          { name: 'footer', kind: 'argument' },
        ],
        [
          select('audience', [
            branch('admin', [select('tone', [branch('warm'), branch('other')])]),
            branch('other'),
          ]),
          { name: 'footer', kind: 'argument' },
        ],
      ),
    );
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'missing-reachable-argument',
        argument: 'salutation',
        selectors: { audience: 'admin', tone: 'warm' },
      }),
    );
    expect(result.diagnostics.some(({ argument }) => argument === 'footer')).toBe(false);
  });

  it('returns inconclusive for incomplete fallback data and exploration overflow', () => {
    const incomplete = compareIcuSelectFallbackArgumentLoss(
      input(
        [select('audience', [branch('admin')])],
        [select('audience', [branch('admin'), branch('other')])],
      ),
    );
    expect(incomplete.status).toBe('inconclusive');
    const many = Array.from({ length: 9 }, (_, index) =>
      select(`s${index}`, [branch('a'), branch('other')]),
    );
    const overflow = compareIcuSelectFallbackArgumentLoss(input(many, many));
    expect(overflow.status).toBe('inconclusive');
  });
});
