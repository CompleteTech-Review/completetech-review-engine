import { describe, expect, it } from 'vitest';
import { compareIcuSelectArgumentBinding } from '../src/icu-select-argument-binding.js';
import type { FormatJsMessageObservation } from '../src/formatjs-placeholder-parity.js';

const obs = (
  id: string,
  arguments_: NonNullable<FormatJsMessageObservation['arguments']>,
  file = 'en.json',
): FormatJsMessageObservation => ({
  id,
  location: { file, line: 1 },
  status: 'parsed',
  arguments: arguments_,
});
const sel = (
  name: string,
  labels = ['admin', 'other'],
  nested: NonNullable<FormatJsMessageObservation['arguments']> = [],
) => ({
  name,
  kind: 'select',
  branches: labels.map((selector) => ({ selector, arguments: selector === 'other' ? nested : [] })),
});
const input = (source: FormatJsMessageObservation, target: FormatJsMessageObservation) => ({
  targetLocale: 'fr',
  source: [source],
  target: [target],
  requiredMessageIds: ['m'],
  sourceComplete: true,
  targetComplete: true,
});

describe('ICU select argument binding', () => {
  it('finds a nested select bound to the wrong variable despite equal placeholder sets', () => {
    const result = compareIcuSelectArgumentBinding(
      input(
        obs('m', [
          sel(
            'outer',
            ['other'],
            [
              sel(
                'audience',
                ['admin', 'other'],
                [
                  { name: 'role', kind: 'argument' },
                  { name: 'person', kind: 'argument' },
                ],
              ),
            ],
          ),
        ]),
        obs(
          'm',
          [
            sel(
              'outer',
              ['other'],
              [
                sel(
                  'role',
                  ['admin', 'other'],
                  [
                    { name: 'role', kind: 'argument' },
                    { name: 'person', kind: 'argument' },
                  ],
                ),
              ],
            ),
          ],
          'fr.json',
        ),
      ),
    );
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'binding-changed',
        messageId: 'm',
        locale: 'fr',
        sourceArgument: 'audience',
        targetArgument: 'role',
      }),
    );
  });

  it('matches reordered branches and independent sibling selects structurally', () => {
    const result = compareIcuSelectArgumentBinding(
      input(
        obs('m', [sel('audience'), sel('plan', ['free', 'paid', 'other'])]),
        obs(
          'm',
          [sel('plan', ['other', 'paid', 'free']), sel('audience', ['other', 'admin'])],
          'fr.json',
        ),
      ),
    );
    expect(result).toMatchObject({ status: 'checked', diagnostics: [] });
  });

  it('marks repeated equivalent sibling selects ambiguous', () => {
    const result = compareIcuSelectArgumentBinding(
      input(obs('m', [sel('a'), sel('b')]), obs('m', [sel('a')], 'fr.json')),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'ambiguous-select' }),
    );
  });

  it('ignores quoted braces because it consumes parsed observations, and reports missing other', () => {
    const result = compareIcuSelectArgumentBinding(
      input(
        obs('m', [sel('mode', ['open', 'closed'])]),
        obs('m', [sel('mode', ['closed', 'open'])], 'fr.json'),
      ),
    );
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'missing-other-branch' }),
    );
  });

  it('rejects over limit inventories', () => {
    const item = obs('m', [sel('mode')]);
    expect(() =>
      compareIcuSelectArgumentBinding({
        ...input(item, item),
        requiredMessageIds: Array(5001).fill('m'),
      }),
    ).toThrow('resource limit');
    expect(() =>
      compareIcuSelectArgumentBinding({ ...input(item, item), source: Array(5001).fill(item) }),
    ).toThrow('resource limit');
  });
});
