import { describe, expect, it } from 'vitest';
import { inspectTranslationNamespaceKeyShape } from '../src/translation-namespace-key-shape.js';

const base = () => ({
  resources: [
    {
      locale: 'fr',
      namespace: 'common',
      tree: { menu: { title: 'Titre' }, 'menu.title': 'Autre' },
    },
  ],
  settings: { keySeparator: '.', namespaces: ['common'] },
});

describe('translation namespace key shape', () => {
  it('reports nested and literal dotted declarations that resolve to one path without values', () => {
    const result = inspectTranslationNamespaceKeyShape(base());
    expect(result.conflicts).toEqual([
      {
        locale: 'fr',
        namespace: 'common',
        kind: 'duplicate-path',
        lookupPath: ['menu', 'title'],
        locations: [['menu', 'title'], ['menu.title']],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('Titre');
  });

  it('keeps flat keys distinct when the separator is disabled', () => {
    expect(
      inspectTranslationNamespaceKeyShape({
        ...base(),
        settings: { keySeparator: false, namespaces: ['common'] },
      }).conflicts,
    ).toEqual([]);
  });

  it('uses a caller supplied custom separator', () => {
    const input = {
      resources: [
        { locale: 'fr', namespace: 'common', tree: { menu: { title: 'A' }, 'menu/title': 'B' } },
      ],
      settings: { keySeparator: '/', namespaces: ['common'] },
    };
    expect(inspectTranslationNamespaceKeyShape(input).conflicts[0]?.lookupPath).toEqual([
      'menu',
      'title',
    ]);
  });

  it('reports leaf and object prefix conflicts', () => {
    const input = {
      resources: [{ locale: 'fr', namespace: 'common', tree: { menu: 'A', 'menu.title': 'B' } }],
      settings: { keySeparator: '.', namespaces: ['common'] },
    };
    expect(inspectTranslationNamespaceKeyShape(input).conflicts.map((c) => c.kind)).toEqual([
      'leaf-object-prefix',
    ]);
  });

  it('keeps namespaces separate', () => {
    const input = {
      resources: [
        { locale: 'fr', namespace: 'common', tree: { a: { b: 'A' } } },
        { locale: 'fr', namespace: 'other', tree: { 'a.b': 'B' } },
      ],
      settings: { keySeparator: '.', namespaces: ['common', 'other'] },
    };
    expect(inspectTranslationNamespaceKeyShape(input).conflicts).toEqual([]);
  });

  it('reports missing or mismatched effective settings as uncertainty', () => {
    expect(inspectTranslationNamespaceKeyShape({ resources: base().resources }).uncertain).toEqual([
      { locale: 'fr', namespace: 'common', reason: 'missing-key-separator' },
      { locale: 'fr', namespace: 'common', reason: 'missing-namespace-settings' },
    ]);
    expect(
      inspectTranslationNamespaceKeyShape({
        ...base(),
        settings: { keySeparator: '.', namespaces: ['other'] },
      }).uncertain[0]?.reason,
    ).toBe('namespace-not-configured');
  });
});
