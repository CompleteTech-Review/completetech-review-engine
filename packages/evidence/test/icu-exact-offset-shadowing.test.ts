import { describe, expect, it } from 'vitest';
import {
  analyzeIcuExactOffsetShadowing,
  type IcuExactOffsetMessage,
} from '../src/icu-exact-offset-shadowing.js';

const location = (file: string, line: number) => ({ file, line });
const message = (
  id: string,
  arguments_: IcuExactOffsetMessage['arguments'],
  file: string,
  line: number,
): IcuExactOffsetMessage => ({
  id,
  location: location(file, line),
  status: 'parsed',
  arguments: arguments_ ?? [],
});
const plural = (
  name: string,
  branches: NonNullable<IcuExactOffsetMessage['arguments']>[number]['branches'],
  offset = 0,
) => ({ name, kind: 'plural', offset, branches: branches ?? [] });
const branch = (selector: string, names: string[]) => ({
  selector,
  arguments: names.map((name) => ({ name, kind: 'argument' })),
});

describe('ICU exact selector offset shadowing', () => {
  it('uses exact matching before offset and identifies an intercepted sample missing a branch argument', () => {
    const result = analyzeIcuExactOffsetShadowing({
      targetLocale: 'fr-FR',
      sampleCounts: [2],
      source: [
        message(
          'items',
          [plural('count', [branch('one', ['label']), branch('other', ['label'])], 1)],
          'en.json',
          1,
        ),
      ],
      target: [
        message(
          'items',
          [
            plural(
              'count',
              [branch('=2', []), branch('one', ['label']), branch('other', ['label'])],
              1,
            ),
          ],
          'fr.json',
          4,
        ),
      ],
      categories: [
        { side: 'source', messageId: 'items', path: ['count'], adjustedCount: 1, category: 'one' },
        { side: 'target', messageId: 'items', path: ['count'], adjustedCount: 1, category: 'one' },
      ],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'shadowed-branch-missing-argument',
        messageId: 'items',
        sourceLocation: location('en.json', 1),
        targetLocation: location('fr.json', 4),
        argument: 'count',
        path: ['count'],
        sampleCount: 2,
        sourceSelector: 'one',
        targetSelector: '=2',
        missingArguments: ['label'],
      },
    ]);
  });

  it('uses caller category observations for fallback branches and checks every sample count', () => {
    const result = analyzeIcuExactOffsetShadowing({
      targetLocale: 'fr-FR',
      sampleCounts: [1, 2],
      source: [message('m', [plural('n', [branch('one', ['x']), branch('other', ['x'])])], 's', 1)],
      target: [message('m', [plural('n', [branch('one', ['x']), branch('other', [])])], 't', 2)],
      categories: [
        { side: 'source', messageId: 'm', path: ['n'], adjustedCount: 1, category: 'one' },
        { side: 'source', messageId: 'm', path: ['n'], adjustedCount: 2, category: 'other' },
        { side: 'target', messageId: 'm', path: ['n'], adjustedCount: 1, category: 'one' },
        { side: 'target', messageId: 'm', path: ['n'], adjustedCount: 2, category: 'other' },
      ],
    });
    expect(result.diagnostics).toMatchObject([
      { sampleCount: 2, sourceSelector: 'other', targetSelector: 'other', missingArguments: ['x'] },
    ]);
  });

  it('keeps repeated names in nested scopes distinct and reports missing category data as inconclusive', () => {
    const nested = (selector: string) =>
      plural('n', [branch(selector, selector.startsWith('=') ? [] : ['x']), branch('other', [])]);
    const base = {
      targetLocale: 'en',
      sampleCounts: [1],
      source: [
        message(
          'm',
          [
            {
              name: 'mode',
              kind: 'select',
              branches: [
                { selector: 'a', arguments: [nested('one')] },
                { selector: 'b', arguments: [nested('one')] },
              ],
            },
          ],
          's',
          1,
        ),
      ],
      target: [
        message(
          'm',
          [
            {
              name: 'mode',
              kind: 'select',
              branches: [
                { selector: 'a', arguments: [nested('=1')] },
                { selector: 'b', arguments: [nested('=1')] },
              ],
            },
          ],
          't',
          1,
        ),
      ],
    };
    const missing = analyzeIcuExactOffsetShadowing(base);
    expect(missing.status).toBe('inconclusive');
    expect(missing.diagnostics).toMatchObject([
      { code: 'category-unavailable', path: ['mode', 'a', 'n'] },
      { code: 'category-unavailable', path: ['mode', 'b', 'n'] },
    ]);
    const categorized = analyzeIcuExactOffsetShadowing({
      ...base,
      categories: [
        {
          side: 'source',
          messageId: 'm',
          path: ['mode', 'a', 'n'],
          adjustedCount: 1,
          category: 'one',
        },
        {
          side: 'source',
          messageId: 'm',
          path: ['mode', 'b', 'n'],
          adjustedCount: 1,
          category: 'one',
        },
        {
          side: 'target',
          messageId: 'm',
          path: ['mode', 'a', 'n'],
          adjustedCount: 0,
          category: 'other',
        },
        {
          side: 'target',
          messageId: 'm',
          path: ['mode', 'b', 'n'],
          adjustedCount: 0,
          category: 'other',
        },
      ],
    });
    expect(categorized.diagnostics).toMatchObject([
      { code: 'shadowed-branch-missing-argument', path: ['mode', 'a', 'n'], targetSelector: '=1' },
      { code: 'shadowed-branch-missing-argument', path: ['mode', 'b', 'n'], targetSelector: '=1' },
    ]);
  });
});
