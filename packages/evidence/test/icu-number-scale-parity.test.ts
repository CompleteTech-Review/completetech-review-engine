import { describe, expect, it } from 'vitest';
import { compareIcuNumberScaleParity } from '../src/icu-number-scale-parity.js';
import type {
  IcuFormatStyleArgument,
  IcuFormatStyleObservation,
} from '../src/icu-format-style-parity.js';

const loc = (line: number) => ({ file: 'messages.json', line, column: 2 });
const number = (skeleton?: string, name = 'amount'): IcuFormatStyleArgument => ({
  name,
  kind: 'number',
  ...(skeleton === undefined ? {} : { formatting: { status: 'available', skeleton } as const }),
});
const obs = (id: string, args: readonly IcuFormatStyleArgument[], line: number) => ({
  id,
  location: loc(line),
  status: 'parsed' as const,
  arguments: args,
});
const run = (
  source: readonly IcuFormatStyleObservation[],
  target: readonly IcuFormatStyleObservation[],
) =>
  compareIcuNumberScaleParity({
    targetLocale: 'fr-FR',
    source,
    target,
    requiredMessageIds: ['price'],
    sourceComplete: true,
    targetComplete: true,
  });

describe('ICU number scale parity', () => {
  it('normalizes equivalent decimal factors exactly and retains static tool evidence', () => {
    const result = run(
      [obs('price', [number('currency/USD scale/1.2500')], 1)],
      [obs('price', [number('scale/1.25 currency/USD')], 4)],
    );
    expect(result).toMatchObject({ evidenceLevel: 'static_tool', diagnostics: [] });
  });

  it('detects changed effective magnitudes despite matching currency and argument names', () => {
    expect(
      run(
        [obs('price', [number('currency/USD scale/2')], 2)],
        [obs('price', [number('currency/USD scale/3')], 8)],
      ).diagnostics,
    ).toEqual([
      {
        code: 'scale-changed',
        messageId: 'price',
        sourceLocation: loc(2),
        targetLocation: loc(8),
        argument: 'amount',
        path: [],
        sourceScale: '2',
        targetScale: '3',
      },
    ]);
  });

  it('compares percent and explicit scaling against the effective factor', () => {
    expect(
      run([obs('price', [number('percent')], 1)], [obs('price', [number('scale/1.0 percent')], 2)])
        .diagnostics,
    ).toEqual([]);
    expect(
      run([obs('price', [number('percent')], 1)], [obs('price', [number('scale/2 percent')], 2)])
        .diagnostics[0],
    ).toMatchObject({ sourceScale: '100', targetScale: '200' });
  });

  it('matches nested selector paths and keeps two uses of one argument distinct', () => {
    const source = obs(
      'price',
      [
        {
          name: 'mode',
          kind: 'select',
          branches: [{ selector: 'retail', arguments: [number('scale/2'), number('scale/4')] }],
        },
      ],
      1,
    );
    const target = obs(
      'price',
      [
        {
          name: 'mode',
          kind: 'select',
          branches: [{ selector: 'retail', arguments: [number('scale/4'), number('scale/5')] }],
        },
      ],
      5,
    );
    const result = run([source], [target]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'scale-changed',
      argument: 'amount',
      path: ['mode', 'retail'],
      sourceLocation: loc(1),
      targetLocation: loc(5),
    });
  });

  it('treats omitted formatting metadata as the default factor of one', () => {
    expect(
      run([obs('price', [number()], 1)], [obs('price', [number('scale/1.0')], 2)]).diagnostics,
    ).toEqual([]);
    expect(
      run([obs('price', [number()], 1)], [obs('price', [number('scale/10')], 2)]).diagnostics[0],
    ).toMatchObject({ sourceScale: '1', targetScale: '10' });
  });

  it('marks unsupported or unavailable scale metadata inconclusive with both locations', () => {
    const result = run(
      [obs('price', [number('scale/0')], 3)],
      [obs('price', [number('scale/2')], 7)],
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'scale-metadata-inconclusive',
        messageId: 'price',
        sourceLocation: loc(3),
        targetLocation: loc(7),
        argument: 'amount',
        path: [],
        side: 'source',
      },
    ]);

    const unavailable = run(
      [
        obs(
          'price',
          [{ name: 'amount', kind: 'number', formatting: { status: 'unavailable' } }],
          3,
        ),
      ],
      [obs('price', [number('scale/2')], 7)],
    );
    expect(unavailable.diagnostics[0]).toMatchObject({
      code: 'scale-metadata-inconclusive',
      sourceLocation: loc(3),
      targetLocation: loc(7),
      side: 'source',
    });
  });
});
