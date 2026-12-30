import { describe, expect, it } from 'vitest';
import {
  compareLocaleNamespaces,
  LOCALE_NAMESPACE_COVERAGE_VERSION,
  type LocaleNamespaceCoverageInput,
} from '../src/locale-namespace-coverage.js';

const base = (): LocaleNamespaceCoverageInput => ({
  namespaces: ['common', 'billing'],
  requiredKeysByNamespace: {
    common: [['greeting'], ['menu', 'title'], ['menu.title']],
    billing: [['invoice', 'total'], ['invoice.total']],
  },
  sourceResources: [
    {
      namespace: 'billing',
      file: 'locales/en/billing.json',
      tree: {
        invoice: { total: 'Total {{amount}} {{- currency}}' },
        'invoice.total': 'Literal total {{amount}}',
      },
      complete: true,
    },
    {
      namespace: 'common',
      file: 'locales/en/common.json',
      tree: {
        greeting: 'Hello {{name}}',
        menu: { title: 'Menu {{section}}' },
        'menu.title': 'Literal menu {{section}}',
      },
      complete: true,
    },
  ],
  targetResources: [
    {
      namespace: 'common',
      file: 'locales/fr/common.json',
      tree: {
        greeting: 'Bonjour {{name}}',
        menu: { title: 'Menu {{section}}' },
        'menu.title': 'Menu litteral {{section}}',
      },
      complete: true,
    },
    {
      namespace: 'billing',
      file: 'locales/fr/billing.json',
      tree: {
        invoice: { total: 'Total {{- currency}} {{amount}}' },
        'invoice.total': 'Total litteral {{amount}}',
      },
      complete: true,
    },
  ],
  sourceNamespacesComplete: true,
  targetNamespacesComplete: true,
  interpolation: { prefix: '{{', suffix: '}}' },
});

describe('locale namespace coverage', () => {
  it('compares matching namespaces in explicit order, preserves file labels, and emits static_tool without bodies', () => {
    const result = compareLocaleNamespaces(base());
    expect(result).toEqual({
      validatorVersion: LOCALE_NAMESPACE_COVERAGE_VERSION,
      evidenceLevel: 'static_tool',
      resourceValidatorVersion: '1.0.0',
      namespaces: [
        {
          namespace: 'common',
          status: 'compared',
          sourceFile: 'locales/en/common.json',
          targetFile: 'locales/fr/common.json',
          validatorVersion: '1.0.0',
        },
        {
          namespace: 'billing',
          status: 'compared',
          sourceFile: 'locales/en/billing.json',
          targetFile: 'locales/fr/billing.json',
          validatorVersion: '1.0.0',
        },
      ],
      diagnostics: [],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('Bonjour');
    expect(serialized).not.toContain('Total litteral');
    expect(serialized).not.toContain('Hello');
  });

  it('distinguishes missing target namespace in complete inventory from unobserved namespace', () => {
    const completeInput: LocaleNamespaceCoverageInput = {
      ...base(),
      targetResources: base().targetResources.filter((r) => r.namespace === 'common'),
      targetNamespacesComplete: true,
    };
    const completeResult = compareLocaleNamespaces(completeInput);
    expect(completeResult.namespaces[1]).toEqual({
      namespace: 'billing',
      status: 'missing-namespace',
      sourceFile: 'locales/en/billing.json',
    });
    expect(completeResult.diagnostics).toEqual([
      {
        code: 'missing-namespace',
        namespace: 'billing',
        sourceFile: 'locales/en/billing.json',
      },
    ]);

    const incompleteResult = compareLocaleNamespaces({
      ...completeInput,
      targetNamespacesComplete: false,
    });
    expect(incompleteResult.namespaces[1]).toEqual({
      namespace: 'billing',
      status: 'unknown-namespace',
      sourceFile: 'locales/en/billing.json',
    });
    expect(incompleteResult.diagnostics).toEqual([
      {
        code: 'unknown-namespace',
        namespace: 'billing',
        sourceFile: 'locales/en/billing.json',
      },
    ]);
  });

  it('distinguishes missing source resource in complete inventory from unobserved source namespace', () => {
    const completeInput: LocaleNamespaceCoverageInput = {
      ...base(),
      sourceResources: base().sourceResources.filter((r) => r.namespace === 'common'),
      sourceNamespacesComplete: true,
    };
    const completeResult = compareLocaleNamespaces(completeInput);
    expect(completeResult.namespaces[1]).toEqual({
      namespace: 'billing',
      status: 'missing-source-namespace',
      targetFile: 'locales/fr/billing.json',
    });
    expect(completeResult.diagnostics).toEqual([
      {
        code: 'missing-source-namespace',
        namespace: 'billing',
        targetFile: 'locales/fr/billing.json',
      },
    ]);

    const incompleteResult = compareLocaleNamespaces({
      ...completeInput,
      sourceNamespacesComplete: false,
    });
    expect(incompleteResult.namespaces[1]).toEqual({
      namespace: 'billing',
      status: 'unknown-source-namespace',
      targetFile: 'locales/fr/billing.json',
    });
    expect(incompleteResult.diagnostics).toEqual([
      {
        code: 'unknown-source-namespace',
        namespace: 'billing',
        targetFile: 'locales/fr/billing.json',
      },
    ]);
  });

  it('never satisfies a missing key with the same spelling from another namespace', () => {
    const input: LocaleNamespaceCoverageInput = {
      namespaces: ['common', 'billing'],
      requiredKeysByNamespace: {
        common: [['shared']],
        billing: [['shared']],
      },
      sourceResources: [
        {
          namespace: 'common',
          file: 'en/common.json',
          tree: { shared: 'Common value' },
          complete: true,
        },
        {
          namespace: 'billing',
          file: 'en/billing.json',
          tree: { shared: 'Billing value' },
          complete: true,
        },
      ],
      targetResources: [
        {
          namespace: 'common',
          file: 'fr/common.json',
          tree: { shared: 'Valeur commune' },
          complete: true,
        },
        {
          namespace: 'billing',
          file: 'fr/billing.json',
          tree: {},
          complete: true,
        },
      ],
      sourceNamespacesComplete: true,
      targetNamespacesComplete: true,
      interpolation: { prefix: '{{', suffix: '}}' },
    };

    const result = compareLocaleNamespaces(input);
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-key',
        namespace: 'billing',
        sourceFile: 'en/billing.json',
        targetFile: 'fr/billing.json',
        path: ['shared'],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('Valeur commune');
  });

  it('preserves dotted literal keys separately from nested paths', () => {
    const input: LocaleNamespaceCoverageInput = {
      namespaces: ['common'],
      requiredKeysByNamespace: {
        common: [['menu', 'title'], ['menu.title']],
      },
      sourceResources: [
        {
          namespace: 'common',
          file: 'en/common.json',
          tree: {
            menu: { title: 'Nested {{a}}' },
            'menu.title': 'Literal {{b}}',
          },
          complete: true,
        },
      ],
      targetResources: [
        {
          namespace: 'common',
          file: 'fr/common.json',
          tree: {
            menu: { title: 'Imbrique {{a}}' },
          },
          complete: true,
        },
      ],
      sourceNamespacesComplete: true,
      targetNamespacesComplete: true,
      interpolation: { prefix: '{{', suffix: '}}' },
    };

    const result = compareLocaleNamespaces(input);
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-key',
        namespace: 'common',
        sourceFile: 'en/common.json',
        targetFile: 'fr/common.json',
        path: ['menu.title'],
      },
    ]);
  });

  it('reports variable mismatches and preserves source and target file labels', () => {
    const input: LocaleNamespaceCoverageInput = {
      ...base(),
      targetResources: [
        {
          namespace: 'common',
          file: 'locales/fr/common.json',
          tree: {
            greeting: 'Bonjour {{user}}',
            menu: { title: 'Menu {{section}}' },
            'menu.title': 'Menu litteral {{section}}',
          },
          complete: true,
        },
        {
          namespace: 'billing',
          file: 'locales/fr/billing.json',
          tree: {
            invoice: { total: 'Total {{currency}} {{amount}}' },
            'invoice.total': 'Total litteral {{amount}}',
          },
          complete: true,
        },
      ],
    };

    const result = compareLocaleNamespaces(input);
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-variable',
        namespace: 'common',
        sourceFile: 'locales/en/common.json',
        targetFile: 'locales/fr/common.json',
        path: ['greeting'],
        variable: 'name',
        escaping: 'escaped',
      },
      {
        code: 'added-variable',
        namespace: 'common',
        sourceFile: 'locales/en/common.json',
        targetFile: 'locales/fr/common.json',
        path: ['greeting'],
        variable: 'user',
        escaping: 'escaped',
      },
      {
        code: 'missing-variable',
        namespace: 'billing',
        sourceFile: 'locales/en/billing.json',
        targetFile: 'locales/fr/billing.json',
        path: ['invoice', 'total'],
        variable: 'currency',
        escaping: 'unescaped',
      },
      {
        code: 'added-variable',
        namespace: 'billing',
        sourceFile: 'locales/en/billing.json',
        targetFile: 'locales/fr/billing.json',
        path: ['invoice', 'total'],
        variable: 'currency',
        escaping: 'escaped',
      },
    ]);
  });

  it('produces deterministic ordering independent of resource observation order', () => {
    const inputA: LocaleNamespaceCoverageInput = {
      ...base(),
      namespaces: ['billing', 'common'],
      targetResources: [
        {
          namespace: 'common',
          file: 'locales/fr/common.json',
          tree: {},
          complete: true,
        },
        {
          namespace: 'billing',
          file: 'locales/fr/billing.json',
          tree: {},
          complete: true,
        },
      ],
    };
    const inputB: LocaleNamespaceCoverageInput = {
      ...inputA,
      sourceResources: [...inputA.sourceResources].reverse(),
      targetResources: [...inputA.targetResources].reverse(),
    };

    const resultA = compareLocaleNamespaces(inputA);
    const resultB = compareLocaleNamespaces(inputB);
    expect(resultA).toEqual(resultB);
    expect(resultA.namespaces.map((n) => n.namespace)).toEqual(['billing', 'common']);
    expect(resultA.diagnostics.map((d) => `${d.namespace}:${d.code}`)).toEqual([
      'billing:missing-key',
      'billing:missing-key',
      'common:missing-key',
      'common:missing-key',
      'common:missing-key',
    ]);
  });

  it('rejects duplicate namespace records in namespaces, sourceResources, and targetResources', () => {
    expect(() =>
      compareLocaleNamespaces({
        ...base(),
        namespaces: ['common', 'common'],
      }),
    ).toThrow('duplicate namespace');

    expect(() =>
      compareLocaleNamespaces({
        ...base(),
        sourceResources: [...base().sourceResources, base().sourceResources[0]!],
      }),
    ).toThrow('duplicate namespace record');

    expect(() =>
      compareLocaleNamespaces({
        ...base(),
        targetResources: [...base().targetResources, base().targetResources[0]!],
      }),
    ).toThrow('duplicate namespace record');
  });

  it('ignores extra observed namespaces outside the explicit namespace list without fallback', () => {
    const input: LocaleNamespaceCoverageInput = {
      ...base(),
      sourceResources: [
        ...base().sourceResources,
        {
          namespace: 'extra',
          file: 'locales/en/extra.json',
          tree: { greeting: 'Extra greeting' },
          complete: true,
        },
      ],
      targetResources: [
        ...base().targetResources.filter((r) => r.namespace !== 'common'),
        {
          namespace: 'extra',
          file: 'locales/fr/extra.json',
          tree: { greeting: 'Salut' },
          complete: true,
        },
      ],
    };

    const result = compareLocaleNamespaces(input);
    expect(result.namespaces.map((n) => n.namespace)).toEqual(['common', 'billing']);
    expect(result.namespaces[0]).toEqual({
      namespace: 'common',
      status: 'missing-namespace',
      sourceFile: 'locales/en/common.json',
    });
  });

  it('rejects malformed input and does not mutate caller inputs', () => {
    const input = base();
    const snapshot = structuredClone(input);
    compareLocaleNamespaces(input);
    expect(input).toEqual(snapshot);

    expect(() =>
      compareLocaleNamespaces({
        ...input,
        requiredKeysByNamespace: { common: [['greeting']] },
      }),
    ).toThrow('invalid input');

    expect(() =>
      compareLocaleNamespaces({
        ...input,
        requiredKeysByNamespace: {
          ...input.requiredKeysByNamespace,
          unexpected: [['k']],
        },
      }),
    ).toThrow('invalid input');

    expect(() =>
      compareLocaleNamespaces({
        ...input,
        namespaces: [''],
      }),
    ).toThrow('invalid namespace');

    expect(() =>
      compareLocaleNamespaces({
        ...input,
        sourceResources: [
          { namespace: 'common', file: '  ', tree: {}, complete: true },
          input.sourceResources[0]!,
        ],
      }),
    ).toThrow('invalid file');
  });
});
