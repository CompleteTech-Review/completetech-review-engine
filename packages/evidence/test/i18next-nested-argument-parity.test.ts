import { describe, expect, it } from 'vitest';
import { compareI18nextNestedArgumentParity } from '../src/i18next-nested-argument-parity.js';

const call = (
  occurrence: number,
  bindings: { argument: string; variable: string }[] | null,
  keyPath = ['label'],
) => ({
  target: { namespace: 'common', keyPath },
  occurrence,
  location: { file: 'src/messages.ts', line: occurrence + 1, column: 4 },
  options:
    bindings === null ? { kind: 'dynamic' as const } : { kind: 'explicit' as const, bindings },
});
const inventory = (calls: ReturnType<typeof call>[], complete = true) => ({
  caller: { namespace: 'page', keyPath: ['title'] },
  calls,
  complete,
});
const base = () => ({
  file: 'src/messages.ts',
  source: inventory([call(0, [{ argument: 'name', variable: 'userName' }])]),
  target: inventory([call(0, [{ argument: 'name', variable: 'userName' }])]),
});

describe('i18next nested argument parity', () => {
  it('accepts reordered options and unchanged literal bindings', () => {
    const input = {
      ...base(),
      source: inventory([
        call(0, [
          { argument: 'name', variable: 'userName' },
          { argument: 'count', variable: 'total' },
        ]),
      ]),
      target: inventory([
        call(0, [
          { argument: 'count', variable: 'total' },
          { argument: 'name', variable: 'userName' },
        ]),
      ]),
    };
    expect(compareI18nextNestedArgumentParity(input).diagnostics).toEqual([]);
  });

  it('reports removed and rebound arguments with identifiers and locations only', () => {
    const input = {
      ...base(),
      source: inventory([
        call(0, [
          { argument: 'name', variable: 'userName' },
          { argument: 'count', variable: 'total' },
        ]),
      ]),
      target: inventory([call(0, [{ argument: 'name', variable: 'displayName' }])]),
    };
    const result = compareI18nextNestedArgumentParity(input);
    expect(result.diagnostics).toEqual([
      {
        code: 'rebound-argument',
        argument: 'name',
        fromVariable: 'userName',
        toVariable: 'displayName',
        sourceLocation: { file: 'src/messages.ts', line: 1, column: 4 },
        targetLocation: { file: 'src/messages.ts', line: 1, column: 4 },
      },
      {
        code: 'removed-argument',
        argument: 'count',
        variable: 'total',
        location: { file: 'src/messages.ts', line: 1, column: 4 },
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('translation prose');
  });

  it('matches repeated calls to the same resolved key by stable occurrence', () => {
    const source = inventory([
      call(0, [{ argument: 'value', variable: 'first' }]),
      call(1, [{ argument: 'value', variable: 'second' }]),
    ]);
    const target = inventory([call(0, [{ argument: 'value', variable: 'first' }]), call(1, [])]);
    expect(compareI18nextNestedArgumentParity({ ...base(), source, target }).diagnostics).toEqual([
      {
        code: 'removed-argument',
        argument: 'value',
        variable: 'second',
        location: { file: 'src/messages.ts', line: 2, column: 4 },
      },
    ]);
  });

  it('treats a variable rename as a rebind and keeps namespace collisions distinct', () => {
    const input = {
      ...base(),
      source: inventory([
        call(0, [{ argument: 'value', variable: 'oldName' }]),
        {
          ...call(0, [{ argument: 'value', variable: 'same' }]),
          target: { namespace: 'other', keyPath: ['label'] },
        },
      ]),
      target: inventory([
        call(0, [{ argument: 'value', variable: 'newName' }]),
        {
          ...call(0, [{ argument: 'value', variable: 'same' }]),
          target: { namespace: 'other', keyPath: ['label'] },
        },
      ]),
    };
    expect(compareI18nextNestedArgumentParity(input).diagnostics).toMatchObject([
      { code: 'rebound-argument', fromVariable: 'oldName', toVariable: 'newName' },
    ]);
    expect(() =>
      compareI18nextNestedArgumentParity({
        ...input,
        source: {
          ...input.source,
          calls: [
            call(0, []),
            { ...call(0, []), target: { namespace: 'other', keyPath: ['label'] } },
          ],
        },
      }),
    ).not.toThrow();
  });

  it('distinguishes dynamic options from explicitly empty arguments', () => {
    const explicit = compareI18nextNestedArgumentParity({
      ...base(),
      source: inventory([call(0, [])]),
      target: inventory([call(0, [{ argument: 'name', variable: 'name' }])]),
    });
    expect(explicit.diagnostics).toEqual([]);
    const dynamic = compareI18nextNestedArgumentParity({
      ...base(),
      source: inventory([call(0, null)]),
      target: inventory([call(0, [])]),
    });
    expect(dynamic).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'unknown-arguments' }],
    });
  });

  it('marks incomplete extraction inconclusive and avoids claiming missing arguments', () => {
    const result = compareI18nextNestedArgumentParity({
      ...base(),
      source: inventory([call(0, [{ argument: 'name', variable: 'userName' }])], false),
      target: inventory([], true),
    });
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'unknown-arguments' }],
    });
    expect(result.diagnostics).toHaveLength(1);
  });

  it('rejects malformed caller input and duplicate occurrence identities', () => {
    expect(() =>
      compareI18nextNestedArgumentParity({
        ...base(),
        source: inventory([call(0, []), call(0, [])]),
      }),
    ).toThrow('invalid input');
  });
});
