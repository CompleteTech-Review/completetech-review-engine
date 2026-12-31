import { describe, expect, it } from 'vitest';
import {
  compareDesignTokenDeprecations,
  type DesignTokenDeprecationSnapshot,
} from '../src/design-token-deprecations.js';

const snapshot = (
  tokens: DesignTokenDeprecationSnapshot['themes'][number]['tokens'],
  line = 10,
): DesignTokenDeprecationSnapshot => ({
  themes: [{ name: 'light', file: 'theme.json', complete: true, tokens }],
  usages: [{ usageId: 'card-label', theme: 'light', file: 'src/card.css', line, key: 'text' }],
});

describe('design token deprecations', () => {
  it('finds the first deprecated token through a multi-hop alias and keeps usage location', () => {
    const before = snapshot([
      { key: 'text', alias: 'text.alias' },
      { key: 'text.alias', alias: 'ink' },
      { key: 'ink' },
    ]);
    const head = snapshot(
      [
        { key: 'text', alias: 'text.alias' },
        { key: 'text.alias', alias: 'ink', deprecated: true },
        { key: 'ink', deprecated: true },
      ],
      22,
    );
    expect(compareDesignTokenDeprecations(before, head).findings).toEqual([
      {
        usageId: 'card-label',
        status: 'newly-deprecated',
        theme: 'light',
        file: 'src/card.css',
        line: 22,
        key: 'text',
        deprecatedKey: 'text.alias',
      },
    ]);
  });

  it('separates a new usage from an existing usage newly affected by deprecation', () => {
    const before = snapshot([{ key: 'text', alias: 'ink' }, { key: 'ink' }]);
    const head: DesignTokenDeprecationSnapshot = {
      themes: [
        {
          name: 'light',
          file: 'theme.json',
          complete: true,
          tokens: [
            { key: 'text', alias: 'ink' },
            { key: 'ink', deprecated: true },
          ],
        },
      ],
      usages: [
        { usageId: 'card-label', theme: 'light', file: 'src/card.css', line: 10, key: 'text' },
        { usageId: 'new-label', theme: 'light', file: 'src/card.css', line: 11, key: 'text' },
      ],
    };
    expect(
      compareDesignTokenDeprecations(before, head).findings.map((finding) => [
        finding.usageId,
        finding.status,
      ]),
    ).toEqual([
      ['card-label', 'newly-deprecated'],
      ['new-label', 'new-use'],
    ]);
  });

  it('detects a retargeted alias and resolves declarations independently per theme', () => {
    const result = compareDesignTokenDeprecations(
      {
        themes: [
          {
            name: 'light',
            file: 'light.json',
            complete: true,
            tokens: [{ key: 'text', alias: 'old' }, { key: 'old' }, { key: 'new' }],
          },
          {
            name: 'dark',
            file: 'dark.json',
            complete: true,
            tokens: [
              { key: 'text', alias: 'old' },
              { key: 'old' },
              { key: 'new', deprecated: true },
            ],
          },
        ],
        usages: [
          { usageId: 'light', theme: 'light', file: 'src/a.css', line: 1, key: 'text' },
          { usageId: 'dark', theme: 'dark', file: 'src/a.css', line: 2, key: 'text' },
        ],
      },
      {
        themes: [
          {
            name: 'light',
            file: 'light.json',
            complete: true,
            tokens: [{ key: 'text', alias: 'new' }, { key: 'old' }, { key: 'new' }],
          },
          {
            name: 'dark',
            file: 'dark.json',
            complete: true,
            tokens: [
              { key: 'text', alias: 'new' },
              { key: 'old' },
              { key: 'new', deprecated: true },
            ],
          },
        ],
        usages: [
          { usageId: 'light', theme: 'light', file: 'src/a.css', line: 1, key: 'text' },
          { usageId: 'dark', theme: 'dark', file: 'src/a.css', line: 2, key: 'text' },
        ],
      },
    );
    expect(result.findings.map(({ usageId, deprecatedKey }) => [usageId, deprecatedKey])).toEqual([
      ['dark', 'new'],
    ]);
  });

  it('retains repeated identities, matches moved lines, and reports incomplete paths as unresolved', () => {
    const before = snapshot([{ key: 'text', alias: 'ink' }, { key: 'ink' }], 10);
    const head: DesignTokenDeprecationSnapshot = {
      themes: [
        {
          name: 'light',
          file: 'theme.json',
          complete: false,
          tokens: [
            { key: 'text', alias: 'ink' },
            { key: 'ink', deprecated: true },
          ],
        },
      ],
      usages: [
        { usageId: 'card-label', theme: 'light', file: 'src/card.css', line: 40, key: 'text' },
        { usageId: 'other-label', theme: 'light', file: 'src/card.css', line: 41, key: 'text' },
      ],
    };
    const result = compareDesignTokenDeprecations(before, head);
    expect(
      result.findings.map((finding) => [finding.usageId, finding.status, finding.line]),
    ).toEqual([
      ['card-label', 'unresolved', 40],
      ['other-label', 'unresolved', 41],
    ]);
    expect(result.incompleteInventory).toEqual([
      { side: 'head', theme: 'light', file: 'theme.json' },
    ]);
  });

  it('fails closed for cycles and traversal beyond the bound', () => {
    const cycle = snapshot([
      { key: 'text', alias: 'a' },
      { key: 'a', alias: 'b' },
      { key: 'b', alias: 'a' },
    ]);
    expect(compareDesignTokenDeprecations(cycle, cycle).findings[0]?.status).toBe('unresolved');
    const tokens = Array.from({ length: 1001 }, (_, i) =>
      i === 1000 ? { key: `k${i}`, deprecated: true } : { key: `k${i}`, alias: `k${i + 1}` },
    );
    const long = {
      themes: [{ name: 'light', file: 'theme.json', complete: true, tokens }],
      usages: Array.from({ length: 500 }, (_, i) => ({
        usageId: `usage-${i}`,
        theme: 'light',
        file: 'src/a.css',
        line: i + 1,
        key: 'k0',
      })),
    };
    expect(() => compareDesignTokenDeprecations(long, long)).toThrow('resource limit');
  });
});
