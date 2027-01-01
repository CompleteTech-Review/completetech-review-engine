import { describe, expect, it } from 'vitest';
import { analyzeI18nextNestingTargetDrift } from '../src/i18next-nesting-target-drift.js';

const key = (locale: string, namespace: string, ...keyPath: string[]) => ({
  locale,
  namespace,
  keyPath,
});
const ref = (from: ReturnType<typeof key>, to: ReturnType<typeof key>, line = 1) => ({
  from,
  to,
  location: { file: `${from.locale}.json`, line, column: 4 },
});
const owner = (locale: string) => key(locale, 'common', 'screen');

describe('offline i18next nesting target drift', () => {
  it('detects an accidental redirect to an existing sibling with locations only', () => {
    const result = analyzeI18nextNestingTargetDrift({
      sourceLocale: 'en',
      targetLocale: 'fr',
      complete: true,
      keys: [
        owner('en'),
        owner('fr'),
        key('en', 'common', 'left'),
        key('fr', 'common', 'left'),
        key('en', 'common', 'right'),
        key('fr', 'common', 'right'),
      ],
      references: [
        ref(owner('en'), key('en', 'common', 'left'), 3),
        ref(owner('fr'), key('fr', 'common', 'right'), 7),
      ],
    });
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        key: { namespace: 'common', keyPath: ['screen'] },
        sourceLocations: [{ file: 'en.json', line: 3, column: 4 }],
        targetLocations: [{ file: 'fr.json', line: 7, column: 4 }],
        sourceTargets: [{ namespace: 'common', keyPath: ['left'] }],
        targetTargets: [{ namespace: 'common', keyPath: ['right'] }],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('translation text');
  });

  it('compares explicit cross-namespace destinations and preserves literal dots in path segments', () => {
    const keys = [
      owner('en'),
      owner('fr'),
      key('en', 'buttons.v2', 'save.action'),
      key('fr', 'buttons.v2', 'save.action'),
      key('en', 'buttons', 'v2', 'save', 'action'),
      key('fr', 'buttons', 'v2', 'save', 'action'),
    ];
    const same = analyzeI18nextNestingTargetDrift({
      sourceLocale: 'en',
      targetLocale: 'fr',
      complete: true,
      keys,
      references: [
        ref(owner('en'), key('en', 'buttons.v2', 'save.action')),
        ref(owner('fr'), key('fr', 'buttons.v2', 'save.action')),
      ],
    });
    expect(same.diagnostics).toEqual([]);
    const drift = analyzeI18nextNestingTargetDrift({
      sourceLocale: 'en',
      targetLocale: 'fr',
      complete: true,
      keys,
      references: [
        ref(owner('en'), key('en', 'buttons.v2', 'save.action')),
        ref(owner('fr'), key('fr', 'buttons', 'v2', 'save', 'action')),
      ],
    });
    expect(drift.diagnostics[0]?.sourceTargets).toEqual([
      { namespace: 'buttons.v2', keyPath: ['save.action'] },
    ]);
  });

  it('allows reordered references and requires repeated target counts to match', () => {
    const a = key('en', 'common', 'a');
    const b = key('en', 'common', 'b');
    const af = key('fr', 'common', 'a');
    const bf = key('fr', 'common', 'b');
    const keys = [owner('en'), owner('fr'), a, b, af, bf];
    const result = analyzeI18nextNestingTargetDrift({
      sourceLocale: 'en',
      targetLocale: 'fr',
      complete: true,
      keys,
      references: [
        ref(owner('en'), a),
        ref(owner('en'), b),
        ref(owner('en'), a),
        ref(owner('fr'), bf),
        ref(owner('fr'), af),
        ref(owner('fr'), bf),
      ],
    });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.sourceTargets).toEqual([
      { namespace: 'common', keyPath: ['a'] },
      { namespace: 'common', keyPath: ['a'] },
      { namespace: 'common', keyPath: ['b'] },
    ]);
  });

  it('marks missing inventories and dynamic references uncertain without guessing', () => {
    const result = analyzeI18nextNestingTargetDrift({
      sourceLocale: 'en',
      targetLocale: 'fr',
      complete: false,
      keys: [owner('en')],
      references: [
        { from: owner('en'), kind: 'dynamic', location: { file: 'en.json', line: 2, column: 5 } },
      ],
    });
    expect(result.status).toBe('uncertain');
    expect(result.uncertainty).toEqual(['dynamic-reference', 'incomplete-inventory']);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not infer a fallback locale or namespace for misaligned resolved targets', () => {
    const source = owner('en');
    const target = owner('fr');
    const result = analyzeI18nextNestingTargetDrift({
      sourceLocale: 'en',
      targetLocale: 'fr',
      complete: true,
      keys: [source, target, key('en', 'common', 'label')],
      references: [
        ref(source, key('en', 'common', 'label')),
        ref(target, key('de', 'common', 'label')),
      ],
    });
    expect(result.status).toBe('uncertain');
    expect(result.uncertainty).toEqual(['locale-alignment']);
    expect(result.diagnostics).toEqual([]);
  });
});
