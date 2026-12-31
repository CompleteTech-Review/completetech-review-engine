import { describe, expect, it } from 'vitest';
import {
  correlateFormatJsCallsiteArguments,
  type FormatJsCallsite,
} from '../src/formatjs-callsite-arguments.js';
import type { FormatJsMessageObservation } from '../src/formatjs-placeholder-parity.js';

const location = (line: number) => ({ file: 'src/cart.tsx', line, column: 7 });
const message = (
  arguments_: NonNullable<FormatJsMessageObservation['arguments']> = [],
  status: FormatJsMessageObservation['status'] = 'parsed',
): FormatJsMessageObservation => ({
  id: 'cart.summary',
  location: { file: 'src/messages.ts', line: 4 },
  status,
  ...(status === 'parsed' ? { arguments: arguments_ } : {}),
});
const callsite = (line: number, names: readonly string[], complete = true): FormatJsCallsite => ({
  messageId: { status: 'static', value: 'cart.summary' },
  location: location(line),
  values: { explicitNames: names, complete },
});

describe('FormatJS callsite argument correlation', () => {
  it('checks two callers independently and counts only unconditional selector arguments', () => {
    const result = correlateFormatJsCallsiteArguments({
      messages: [
        message([
          {
            name: 'count',
            kind: 'plural',
            branches: [{ selector: 'other', arguments: [{ name: 'item', kind: 'argument' }] }],
          },
          { name: 'label', kind: 'argument' },
        ]),
      ],
      callsites: [callsite(20, ['count', 'label']), callsite(30, [])],
    });
    expect(result.diagnostics).toMatchObject([
      {
        code: 'missing-argument',
        messageId: 'cart.summary',
        argument: 'count',
        callsiteLocation: location(30),
      },
      {
        code: 'missing-argument',
        messageId: 'cart.summary',
        argument: 'label',
        callsiteLocation: location(30),
      },
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('reports renamed placeholders and ignores branch-only arguments at every nesting depth', () => {
    const result = correlateFormatJsCallsiteArguments({
      messages: [
        message([
          {
            name: 'user',
            kind: 'select',
            branches: [
              {
                selector: 'member',
                arguments: [
                  {
                    name: 'nested',
                    kind: 'select',
                    branches: [
                      { selector: 'yes', arguments: [{ name: 'branchOnly', kind: 'argument' }] },
                    ],
                  },
                ],
              },
            ],
          },
          { name: 'newName', kind: 'argument' },
        ]),
      ],
      callsites: [callsite(12, ['user', 'oldName'])],
    });
    expect(result.diagnostics.map(({ argument }) => argument)).toEqual(['newName']);
  });

  it('treats an empty complete values object as having no supplied arguments', () => {
    const result = correlateFormatJsCallsiteArguments({
      messages: [message([{ name: 'name', kind: 'argument' }])],
      callsites: [callsite(8, [])],
    });
    expect(result.diagnostics).toMatchObject([{ code: 'missing-argument', argument: 'name' }]);
  });

  it('does not claim missing arguments when a spread has unknown shape', () => {
    const result = correlateFormatJsCallsiteArguments({
      messages: [message([{ name: 'name', kind: 'argument' }])],
      callsites: [callsite(8, [], false)],
    });
    expect(result.diagnostics).toMatchObject([{ code: 'unknown-values-shape' }]);
  });

  it('reports unsupported and unavailable parses without inferring arguments', () => {
    const result = correlateFormatJsCallsiteArguments({
      messages: [message(undefined, 'unsupported')],
      callsites: [callsite(8, [])],
    });
    expect(result.diagnostics).toMatchObject([{ code: 'unsupported-syntax' }]);
  });

  it('does not resolve dynamic message IDs by guessing', () => {
    const dynamic: FormatJsCallsite = {
      messageId: { status: 'dynamic' },
      location: location(9),
      values: { explicitNames: [], complete: true },
    };
    const result = correlateFormatJsCallsiteArguments({ messages: [], callsites: [dynamic] });
    expect(result.diagnostics).toMatchObject([{ code: 'dynamic-message-id' }]);
  });
});
