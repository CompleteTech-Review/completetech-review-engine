import { describe, expect, it } from 'vitest';
import {
  I18NEXT_NESTED_VARIABLE_PATHS_LIMITS,
  I18NEXT_NESTED_VARIABLE_PATHS_VERSION,
  compareI18nextNestedVariablePaths,
} from '../src/i18next-nested-variable-paths.js';

const base = () => ({
  file: 'locales/fr.json',
  source: {
    summary: 'Hello {{user.first}} {{user.last}}, billed to {{billing.city}}',
  },
  target: {
    summary: 'Bonjour {{user.last}}, {{user.first}} — facturé à {{billing.city}}',
  },
  requiredKeys: [['summary']],
  sourceComplete: true,
  targetComplete: true,
  interpolation: { prefix: '{{', suffix: '}}' },
  availableInputs: {
    user: { first: 'value', last: 'value' },
    billing: { city: 'value' },
    shipping: { city: 'value' },
  },
  availableInputsComplete: true,
});

describe('i18next nested variable paths', () => {
  it('ignores prose and reordered variables and returns static tool attribution without message text', () => {
    const result = compareI18nextNestedVariablePaths(base());
    expect(result).toEqual({
      file: 'locales/fr.json',
      validatorVersion: I18NEXT_NESTED_VARIABLE_PATHS_VERSION,
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [],
    });
    expect(JSON.stringify(result)).not.toContain('Bonjour');
    expect(JSON.stringify(result)).not.toContain('facturé');
  });

  it('detects a changed property path on the same root object even when counts, root, and formatter match', () => {
    const result = compareI18nextNestedVariablePaths({
      ...base(),
      source: { summary: '{{user.email, lowercase}}' },
      target: { summary: '{{user.phone, lowercase}}' },
      availableInputs: { user: { email: 'value' } },
      availableInputsComplete: true,
    });
    expect(result.status).toBe('checked');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-variable-path',
        path: ['summary'],
        variablePath: ['user', 'email'],
        root: 'user',
        escaping: 'escaped',
        formatter: 'lowercase',
      },
      {
        code: 'added-variable-path',
        path: ['summary'],
        variablePath: ['user', 'phone'],
        root: 'user',
        escaping: 'escaped',
        formatter: 'lowercase',
      },
      {
        code: 'unsupplied-variable-path',
        path: ['summary'],
        variablePath: ['user', 'phone'],
        root: 'user',
        escaping: 'escaped',
        formatter: 'lowercase',
        missingReason: 'missing-property',
      },
    ]);
  });

  it('distinguishes repeated leaves under different parents', () => {
    const matched = compareI18nextNestedVariablePaths({
      ...base(),
      source: { summary: '{{billing.city}} and {{shipping.city}}' },
      target: { summary: '{{shipping.city}} et {{billing.city}}' },
    });
    expect(matched.diagnostics).toEqual([]);

    const swapped = compareI18nextNestedVariablePaths({
      ...base(),
      source: { summary: '{{billing.city}} and {{shipping.city}}' },
      target: { summary: '{{billing.city}} et {{billing.city}}' },
    });
    expect(swapped.diagnostics).toEqual([
      {
        code: 'missing-variable-path',
        path: ['summary'],
        variablePath: ['shipping', 'city'],
        root: 'shipping',
        escaping: 'escaped',
      },
    ]);
  });

  it('reports a missing intermediate object when a parent path is not an object', () => {
    const leafParent = compareI18nextNestedVariablePaths({
      ...base(),
      source: { summary: '{{user.profile.name}}' },
      target: { summary: '{{user.profile.name}}' },
      availableInputs: { user: { profile: 'value' } },
      availableInputsComplete: true,
    });
    expect(leafParent.status).toBe('checked');
    expect(leafParent.diagnostics).toEqual([
      {
        code: 'unsupplied-variable-path',
        path: ['summary'],
        variablePath: ['user', 'profile', 'name'],
        root: 'user',
        escaping: 'escaped',
        missingReason: 'missing-intermediate',
      },
    ]);

    const missingParent = compareI18nextNestedVariablePaths({
      ...base(),
      source: { summary: '{{user.profile.name}}' },
      target: { summary: '{{user.profile.name}}' },
      availableInputs: { user: { first: 'value' } },
      availableInputsComplete: true,
    });
    expect(missingParent.diagnostics).toEqual([
      {
        code: 'unsupplied-variable-path',
        path: ['summary'],
        variablePath: ['user', 'profile', 'name'],
        root: 'user',
        escaping: 'escaped',
        missingReason: 'missing-intermediate',
      },
    ]);

    const missingRoot = compareI18nextNestedVariablePaths({
      ...base(),
      source: { summary: '{{account.name}}' },
      target: { summary: '{{account.name}}' },
      availableInputs: { user: { first: 'value' } },
      availableInputsComplete: true,
    });
    expect(missingRoot.diagnostics).toEqual([
      {
        code: 'unsupplied-variable-path',
        path: ['summary'],
        variablePath: ['account', 'name'],
        root: 'account',
        escaping: 'escaped',
        missingReason: 'missing-root',
      },
    ]);
  });

  it('preserves escaping mode in variable path identity', () => {
    const result = compareI18nextNestedVariablePaths({
      ...base(),
      source: { summary: '{{- user.first}}' },
      target: { summary: '{{user.first}}' },
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'added-variable-path',
        path: ['summary'],
        variablePath: ['user', 'first'],
        root: 'user',
        escaping: 'escaped',
      },
      {
        code: 'missing-variable-path',
        path: ['summary'],
        variablePath: ['user', 'first'],
        root: 'user',
        escaping: 'unescaped',
      },
    ]);
  });

  it('keeps custom delimiters, dynamic keys, and unsupported syntax unresolved', () => {
    const cases = [
      { ...base(), interpolation: { prefix: '[[', suffix: ']]' } },
      { ...base(), nestingSeparator: ':' },
      { ...base(), source: { summary: '$t(other)' } },
      { ...base(), source: { summary: '{{user[key]}}' } },
      { ...base(), source: { summary: '{{user..name}}' } },
      { ...base(), source: { summary: '{{.user.name}}' } },
      { ...base(), source: { summary: '{{user.name.}}' } },
      { ...base(), source: { summary: '{{user.name, number(minimumFractionDigits: 2)}}' } },
      { ...base(), source: { summary: '{{user.name, date, number}}' } },
      { ...base(), source: { summary: '{{user.name' } },
      { ...base(), source: { summary: 'user.name}}' } },
    ];
    for (const input of cases) {
      expect(compareI18nextNestedVariablePaths(input)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'unsupported-syntax', path: ['summary'] }],
      });
    }
  });

  it('keeps literal dots and ambiguous separator shapes unresolved', () => {
    const ambiguous = compareI18nextNestedVariablePaths({
      ...base(),
      source: { summary: '{{user.first.name}}' },
      target: { summary: '{{user.first.name}}' },
      availableInputs: {
        user: {
          first: { name: 'value' },
          'first.name': 'value',
        },
      },
      availableInputsComplete: true,
    });
    expect(ambiguous.status).toBe('inconclusive');
    expect(ambiguous.diagnostics).toEqual([
      {
        code: 'ambiguous-separator',
        path: ['summary'],
        variablePath: ['user', 'first', 'name'],
        root: 'user',
        escaping: 'escaped',
      },
    ]);

    const literalOnly = compareI18nextNestedVariablePaths({
      ...base(),
      source: { summary: '{{user.first.name}}' },
      target: { summary: '{{user.first.name}}' },
      availableInputs: {
        'user.first.name': 'value',
      },
      availableInputsComplete: true,
    });
    expect(literalOnly.status).toBe('inconclusive');
    expect(literalOnly.diagnostics).toEqual([
      {
        code: 'ambiguous-separator',
        path: ['summary'],
        variablePath: ['user', 'first', 'name'],
        root: 'user',
        escaping: 'escaped',
      },
    ]);
  });

  it('respects incomplete source, target, and available input inventories', () => {
    expect(
      compareI18nextNestedVariablePaths({
        ...base(),
        source: {},
        sourceComplete: false,
      }).diagnostics,
    ).toEqual([{ code: 'unknown-key', path: ['summary'] }]);

    expect(
      compareI18nextNestedVariablePaths({
        ...base(),
        target: {},
        targetComplete: false,
      }).diagnostics,
    ).toEqual([{ code: 'unknown-key', path: ['summary'] }]);

    expect(
      compareI18nextNestedVariablePaths({
        ...base(),
        source: {},
        sourceComplete: true,
      }).diagnostics,
    ).toEqual([{ code: 'missing-source-key', path: ['summary'] }]);

    expect(
      compareI18nextNestedVariablePaths({
        ...base(),
        target: {},
        targetComplete: true,
      }).diagnostics,
    ).toEqual([{ code: 'missing-key', path: ['summary'] }]);

    const incompleteInputs = compareI18nextNestedVariablePaths({
      ...base(),
      source: { summary: '{{user.email}}' },
      target: { summary: '{{user.email}}' },
      availableInputs: { user: { first: 'value' } },
      availableInputsComplete: false,
    });
    expect(incompleteInputs.status).toBe('inconclusive');
    expect(incompleteInputs.diagnostics).toEqual([
      {
        code: 'unresolved-input',
        path: ['summary'],
        variablePath: ['user', 'email'],
        root: 'user',
        escaping: 'escaped',
      },
    ]);
  });

  it('exports i18next-formatter-parity limits and bounds malformed inputs and trees', () => {
    expect(I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxTreeNodes).toBe(20_000);
    expect(I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxOccurrencesPerMessage).toBe(5_000);

    const tooMany = '{{user.name}}'.repeat(5_001);
    expect(
      compareI18nextNestedVariablePaths({ ...base(), source: { summary: tooMany } }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'unsupported-syntax' }] });

    expect(() =>
      compareI18nextNestedVariablePaths({ ...base(), source: { summary: ['bad'] } }),
    ).toThrow('invalid resource tree');

    expect(() =>
      compareI18nextNestedVariablePaths({ ...base(), availableInputs: { user: { name: 123 } } }),
    ).toThrow('invalid input shape');

    expect(() => compareI18nextNestedVariablePaths({ ...base(), requiredKeys: [[]] })).toThrow(
      'invalid path',
    );
  });
});
