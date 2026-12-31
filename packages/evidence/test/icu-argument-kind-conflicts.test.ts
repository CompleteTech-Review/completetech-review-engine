import { describe, expect, it } from 'vitest';
import {
  checkIcuArgumentKindConflicts,
  ICU_ARGUMENT_KIND_CONFLICTS_VERSION,
} from '../src/icu-argument-kind-conflicts.js';
import type {
  FormatJsArgument,
  FormatJsMessageObservation,
} from '../src/formatjs-placeholder-parity.js';

const location = (line: number) => ({ file: 'messages.json', line, column: 2 });
const obs = (
  id: string,
  args: readonly FormatJsArgument[],
  line = 1,
): FormatJsMessageObservation => ({
  id,
  location: location(line),
  status: 'parsed',
  arguments: args,
});
const branch = (selector: string, ...args: FormatJsArgument[]) => ({ selector, arguments: args });
const check = (
  target: readonly FormatJsMessageObservation[],
  compatibleKindPairs: readonly (readonly [string, string])[] = [],
) => checkIcuArgumentKindConflicts({ target, compatibleKindPairs });

describe('ICU argument kind conflicts', () => {
  it('reports date and numeric uses that are reachable together inside one branch', () => {
    const result = check([
      obs('date-number', [
        {
          name: 'mode',
          kind: 'select',
          branches: [
            branch('one', { name: 'value', kind: 'date' }, { name: 'value', kind: 'number' }),
          ],
        },
      ]),
    ]);
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toMatchObject([
      {
        code: 'incompatible-argument-kinds',
        messageId: 'date-number',
        argument: 'value',
        firstKind: 'date',
        secondKind: 'number',
        selectorPath: ['mode=one'],
      },
    ]);
  });

  it('keeps sibling alternatives distinct and allows repeated compatible arguments', () => {
    const result = check([
      obs('alternatives', [
        {
          name: 'choice',
          kind: 'select',
          branches: [
            branch('date', { name: 'value', kind: 'date' }),
            branch('count', { name: 'value', kind: 'number' }),
          ],
        },
        { name: 'same', kind: 'argument' },
        { name: 'same', kind: 'argument' },
      ]),
    ]);
    expect(result).toMatchObject({ status: 'checked', diagnostics: [] });
  });

  it('compares outer arguments with reachable descendants and retains nested selector paths', () => {
    const result = check([
      obs('nested', [
        { name: 'value', kind: 'date' },
        {
          name: 'mode',
          kind: 'select',
          branches: [
            branch('inner', { name: 'count', kind: 'number' }, { name: 'value', kind: 'number' }),
          ],
        },
      ]),
    ]);
    expect(result.diagnostics).toMatchObject([
      { argument: 'value', firstKind: 'date', secondKind: 'number', selectorPath: ['mode=inner'] },
    ]);
  });

  it('uses only caller supplied compatible kind pairs', () => {
    const target = [
      obs('policy', [
        { name: 'value', kind: 'date' },
        { name: 'value', kind: 'time' },
      ]),
    ];
    expect(check(target).diagnostics).toHaveLength(1);
    expect(check(target, [['time', 'date']]).diagnostics).toEqual([]);
  });

  it('marks duplicate selector labels as ambiguous reachability', () => {
    const result = check([
      obs('ambiguous', [
        {
          name: 'mode',
          kind: 'select',
          branches: [
            branch('same', { name: 'value', kind: 'date' }),
            branch('same', { name: 'value', kind: 'number' }),
          ],
        },
      ]),
    ]);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toContainEqual({
      code: 'ambiguous-reachability',
      messageId: 'ambiguous',
      secondLocation: location(1),
    });
  });

  it('marks unsupported kinds and missing parse results inconclusive without exposing message text', () => {
    const result = check([
      obs('unsupported-kind', [{ name: 'value', kind: 'custom-format' }]),
      {
        id: 'missing',
        location: location(4),
        status: 'unavailable',
        reason: 'message text ignored',
      },
      { id: 'unsupported-parse', location: location(5), status: 'unsupported' },
    ]);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map(({ code, messageId }) => [code, messageId])).toEqual([
      ['syntax-unavailable', 'missing'],
      ['unsupported-syntax', 'unsupported-kind'],
      ['unsupported-syntax', 'unsupported-parse'],
    ]);
    expect(JSON.stringify(result)).not.toContain('message text ignored');
  });

  it('returns deterministic versioned static_tool evidence', () => {
    const input = [
      obs('z', [
        { name: 'n', kind: 'date' },
        { name: 'n', kind: 'number' },
      ]),
      obs('a', [
        { name: 'n', kind: 'number' },
        { name: 'n', kind: 'date' },
      ]),
    ];
    const first = check(input);
    expect(check(input)).toEqual(first);
    expect(first.validatorVersion).toBe(ICU_ARGUMENT_KIND_CONFLICTS_VERSION);
    expect(first.evidenceLevel).toBe('static_tool');
    expect(first.diagnostics.map((diagnostic) => diagnostic.messageId)).toEqual(['a', 'z']);
  });
});
