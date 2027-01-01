import { describe, expect, it } from 'vitest';
import { findIcuRepeatedSelectPaths } from '../src/icu-repeated-select-paths.js';
import type {
  FormatJsArgument,
  FormatJsMessageObservation,
} from '../src/formatjs-placeholder-parity.js';

const location = { file: 'messages/en.json', line: 4, column: 2 };
const observation = (
  arguments_: readonly FormatJsArgument[],
  status: FormatJsMessageObservation['status'] = 'parsed',
): FormatJsMessageObservation => ({ id: 'message', location, status, arguments: arguments_ });
const arg = (name: string, kind = 'argument'): FormatJsArgument => ({ name, kind });
const branch = (selector: string, ...arguments_: FormatJsArgument[]) => ({
  selector,
  arguments: arguments_,
});
const select = (name: string, ...branches: ReturnType<typeof branch>[]): FormatJsArgument => ({
  name,
  kind: 'select',
  branches,
});

describe('unreachable repeated ICU select paths', () => {
  it('finds an inner literal that contradicts its enclosing exact value', () => {
    const result = findIcuRepeatedSelectPaths(
      observation([
        select(
          'role',
          branch('admin', select('role', branch('user'), branch('other'))),
          branch('other'),
        ),
      ]),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'unreachable-branch',
        messageId: 'message',
        branchPath: ['select:role=admin', 'select:role=user'],
        location,
      },
    ]);
  });

  it('inherits exclusions through outer other branches and keeps a reachable default', () => {
    const result = findIcuRepeatedSelectPaths(
      observation([
        select(
          'role',
          branch('admin', arg('x')),
          branch('guest', arg('y')),
          branch('other', select('role', branch('admin'), branch('member'), branch('other'))),
        ),
      ]),
    );
    expect(result.diagnostics.map((item) => item.branchPath)).toEqual([
      ['select:role=other', 'select:role=admin'],
    ]);
  });

  it('isolates sibling branch scopes', () => {
    const result = findIcuRepeatedSelectPaths(
      observation([
        select(
          'role',
          branch('admin', select('role', branch('admin'))),
          branch('user', select('role', branch('user'))),
          branch('other', select('role', branch('member'), branch('other'))),
        ),
      ]),
    );
    expect(result.diagnostics).toHaveLength(0);
  });

  it('does not conflate different selector names', () => {
    const result = findIcuRepeatedSelectPaths(
      observation([
        select('role', branch('admin', select('tier', branch('user'))), branch('other')),
      ]),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('carries constraints through plural branches without inferring categories', () => {
    const result = findIcuRepeatedSelectPaths(
      observation([
        select(
          'role',
          branch('admin', {
            name: 'count',
            kind: 'plural',
            branches: [branch('one', select('role', branch('guest')))],
          }),
          branch('other'),
        ),
      ]),
    );
    expect(result.diagnostics[0]?.branchPath).toEqual([
      'select:role=admin',
      'plural:count=one',
      'select:role=guest',
    ]);
  });

  it('returns an inconclusive result for unsupported syntax', () => {
    expect(findIcuRepeatedSelectPaths(observation([arg('x', 'custom')])).status).toBe(
      'inconclusive',
    );
    expect(findIcuRepeatedSelectPaths(observation([], 'unavailable')).diagnostics[0]?.code).toBe(
      'syntax-unavailable',
    );
  });
});
