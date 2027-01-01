import { describe, expect, it } from 'vitest';
import {
  checkI18nextNestedContextBinding,
  I18NEXT_NESTED_CONTEXT_BINDING_LIMITS,
  I18NEXT_NESTED_CONTEXT_BINDING_VERSION,
  type I18nextContextNamespaceInventory,
  type I18nextContextRequirement,
  type I18nextNestedContextBindingInput,
  type I18nextNestedContextOccurrence,
} from '../src/i18next-nested-context-binding.js';

const baseRequirements: I18nextContextRequirement[] = [
  { namespace: 'common', baseKey: 'greeting', context: 'formal', resourceKey: 'greeting_formal' },
  { namespace: 'common', baseKey: 'greeting', context: 'casual', resourceKey: 'greeting_casual' },
  { namespace: 'common', baseKey: 'greeting', resourceKey: 'greeting' },
  { namespace: 'common', baseKey: 'farewell', context: 'formal', resourceKey: 'farewell_formal' },
  { namespace: 'common', baseKey: 'farewell', context: 'casual', resourceKey: 'farewell_casual' },
];

const completeCommonInventory: I18nextContextNamespaceInventory = {
  namespace: 'common',
  complete: true,
  keys: ['greeting', 'greeting_formal', 'greeting_casual', 'farewell_formal', 'farewell_casual'],
};

function makeInput(
  overrides: Partial<I18nextNestedContextBindingInput>,
): I18nextNestedContextBindingInput {
  return {
    file: 'locales/fr/common.json',
    contexts: ['formal', 'casual'],
    sourceOccurrences: [],
    targetOccurrences: [],
    requirements: baseRequirements,
    sourceInventory: [completeCommonInventory],
    targetInventory: [completeCommonInventory],
    ...overrides,
  };
}

describe('i18next nested context binding', () => {
  it('accepts a repaired translation where forwarded binding and all variants match', () => {
    const occurrence: I18nextNestedContextOccurrence = {
      callId: 'c1',
      namespace: 'common',
      key: 'banner',
      targetNamespace: 'common',
      targetKey: 'greeting',
      binding: { kind: 'forwarded', variable: 'tone' },
    };
    const result = checkI18nextNestedContextBinding(
      makeInput({
        sourceOccurrences: [occurrence],
        targetOccurrences: [occurrence],
      }),
    );
    expect(result).toEqual({
      file: 'locales/fr/common.json',
      validatorVersion: I18NEXT_NESTED_CONTEXT_BINDING_VERSION,
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [],
    });
  });

  it('detects a literal replacing a forwarded variable and collapsing variants despite unchanged nesting keys', () => {
    const result = checkI18nextNestedContextBinding(
      makeInput({
        sourceOccurrences: [
          {
            callId: 'c1',
            namespace: 'common',
            key: 'banner',
            targetNamespace: 'common',
            targetKey: 'greeting',
            binding: { kind: 'forwarded', variable: 'tone' },
          },
        ],
        targetOccurrences: [
          {
            callId: 'c1',
            namespace: 'common',
            key: 'banner',
            targetNamespace: 'common',
            targetKey: 'greeting',
            binding: { kind: 'literal', value: 'formal' },
          },
        ],
      }),
    );

    expect(result.status).toBe('checked');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'collapsed-context-variants',
        namespace: 'common',
        key: 'banner',
        callId: 'c1',
        targetNamespace: 'common',
        targetKey: 'greeting',
        contexts: ['casual', 'formal'],
        targetResourceKey: 'greeting_formal',
      },
      {
        code: 'context-binding-changed',
        namespace: 'common',
        key: 'banner',
        callId: 'c1',
        targetNamespace: 'common',
        targetKey: 'greeting',
        sourceBinding: { kind: 'forwarded', variable: 'tone' },
        targetBinding: { kind: 'literal', value: 'formal' },
      },
    ]);
  });

  it('detects swapped context options on sibling calls while retaining call identity', () => {
    const sourceOccurrences: I18nextNestedContextOccurrence[] = [
      {
        callId: 'c1',
        namespace: 'common',
        key: 'dialog',
        targetNamespace: 'common',
        targetKey: 'greeting',
        binding: { kind: 'literal', value: 'formal' },
      },
      {
        callId: 'c2',
        namespace: 'common',
        key: 'dialog',
        targetNamespace: 'common',
        targetKey: 'greeting',
        binding: { kind: 'literal', value: 'casual' },
      },
    ];
    const targetOccurrences: I18nextNestedContextOccurrence[] = [
      {
        callId: 'c1',
        namespace: 'common',
        key: 'dialog',
        targetNamespace: 'common',
        targetKey: 'greeting',
        binding: { kind: 'literal', value: 'casual' },
      },
      {
        callId: 'c2',
        namespace: 'common',
        key: 'dialog',
        targetNamespace: 'common',
        targetKey: 'greeting',
        binding: { kind: 'literal', value: 'formal' },
      },
    ];

    const result = checkI18nextNestedContextBinding(
      makeInput({ sourceOccurrences, targetOccurrences }),
    );
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'context-binding-changed',
        namespace: 'common',
        key: 'dialog',
        callId: 'c1',
        targetNamespace: 'common',
        targetKey: 'greeting',
        sourceBinding: { kind: 'literal', value: 'formal' },
        targetBinding: { kind: 'literal', value: 'casual' },
      },
      {
        code: 'context-binding-changed',
        namespace: 'common',
        key: 'dialog',
        callId: 'c2',
        targetNamespace: 'common',
        targetKey: 'greeting',
        sourceBinding: { kind: 'literal', value: 'casual' },
        targetBinding: { kind: 'literal', value: 'formal' },
      },
    ]);
  });

  it('detects swapped forwarded variable names on sibling calls', () => {
    const result = checkI18nextNestedContextBinding(
      makeInput({
        sourceOccurrences: [
          {
            callId: 'c1',
            namespace: 'common',
            key: 'dialog',
            targetNamespace: 'common',
            targetKey: 'greeting',
            binding: { kind: 'forwarded', variable: 'senderTone' },
          },
          {
            callId: 'c2',
            namespace: 'common',
            key: 'dialog',
            targetNamespace: 'common',
            targetKey: 'farewell',
            binding: { kind: 'forwarded', variable: 'recipientTone' },
          },
        ],
        targetOccurrences: [
          {
            callId: 'c1',
            namespace: 'common',
            key: 'dialog',
            targetNamespace: 'common',
            targetKey: 'greeting',
            binding: { kind: 'forwarded', variable: 'recipientTone' },
          },
          {
            callId: 'c2',
            namespace: 'common',
            key: 'dialog',
            targetNamespace: 'common',
            targetKey: 'farewell',
            binding: { kind: 'forwarded', variable: 'senderTone' },
          },
        ],
      }),
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics.map((d) => ({ code: d.code, callId: d.callId }))).toEqual([
      { code: 'context-binding-changed', callId: 'c1' },
      { code: 'context-binding-changed', callId: 'c2' },
    ]);
  });

  it('reports missing variants against a complete target namespace inventory', () => {
    const occurrence: I18nextNestedContextOccurrence = {
      callId: 'c1',
      namespace: 'common',
      key: 'banner',
      targetNamespace: 'common',
      targetKey: 'greeting',
      binding: { kind: 'forwarded', variable: 'tone' },
    };
    const result = checkI18nextNestedContextBinding(
      makeInput({
        sourceOccurrences: [occurrence],
        targetOccurrences: [occurrence],
        targetInventory: [
          { namespace: 'common', complete: true, keys: ['greeting', 'greeting_formal'] },
        ],
      }),
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-context-variant',
        namespace: 'common',
        key: 'banner',
        callId: 'c1',
        targetNamespace: 'common',
        targetKey: 'greeting',
        context: 'casual',
        resourceKey: 'greeting_casual',
      },
    ]);
  });

  it('reports inconclusive results for incomplete inventories, absent namespaces, and dynamic bindings', () => {
    const forwarded: I18nextNestedContextOccurrence = {
      callId: 'c1',
      namespace: 'common',
      key: 'banner',
      targetNamespace: 'common',
      targetKey: 'greeting',
      binding: { kind: 'forwarded', variable: 'tone' },
    };
    const incomplete = checkI18nextNestedContextBinding(
      makeInput({
        sourceOccurrences: [forwarded],
        targetOccurrences: [forwarded],
        targetInventory: [{ namespace: 'common', complete: false, keys: ['greeting_formal'] }],
      }),
    );
    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.diagnostics).toEqual([
      {
        code: 'unknown-context-variant',
        namespace: 'common',
        key: 'banner',
        callId: 'c1',
        targetNamespace: 'common',
        targetKey: 'greeting',
        context: 'casual',
        resourceKey: 'greeting_casual',
        reason: 'incomplete-inventory',
      },
    ]);

    const absent = checkI18nextNestedContextBinding(
      makeInput({
        sourceOccurrences: [forwarded],
        targetOccurrences: [forwarded],
        targetInventory: [],
      }),
    );
    expect(absent.status).toBe('inconclusive');
    expect(absent.diagnostics[0]?.reason).toBe('absent-namespace');

    const dynamic = checkI18nextNestedContextBinding(
      makeInput({
        sourceOccurrences: [forwarded],
        targetOccurrences: [{ ...forwarded, binding: { kind: 'dynamic' } }],
      }),
    );
    expect(dynamic.status).toBe('inconclusive');
    expect(dynamic.diagnostics).toEqual([
      {
        code: 'dynamic-context-binding',
        namespace: 'common',
        key: 'banner',
        callId: 'c1',
        targetNamespace: 'common',
        targetKey: 'greeting',
        sourceBinding: { kind: 'forwarded', variable: 'tone' },
        targetBinding: { kind: 'dynamic' },
      },
    ]);
  });

  it('reports ambiguous resolution when multiple keys map one tuple or multiple contexts share one resource key', () => {
    const occurrence: I18nextNestedContextOccurrence = {
      callId: 'c1',
      namespace: 'common',
      key: 'banner',
      targetNamespace: 'common',
      targetKey: 'greeting',
      binding: { kind: 'forwarded', variable: 'tone' },
    };

    const duplicateTuple = checkI18nextNestedContextBinding(
      makeInput({
        sourceOccurrences: [occurrence],
        targetOccurrences: [occurrence],
        requirements: [
          {
            namespace: 'common',
            baseKey: 'greeting',
            context: 'formal',
            resourceKey: 'greeting_formal_a',
          },
          {
            namespace: 'common',
            baseKey: 'greeting',
            context: 'formal',
            resourceKey: 'greeting_formal_b',
          },
          {
            namespace: 'common',
            baseKey: 'greeting',
            context: 'casual',
            resourceKey: 'greeting_casual',
          },
        ],
      }),
    );
    expect(duplicateTuple.status).toBe('inconclusive');
    expect(duplicateTuple.diagnostics).toEqual([
      {
        code: 'ambiguous-context-resolution',
        namespace: 'common',
        key: 'banner',
        callId: 'c1',
        targetNamespace: 'common',
        targetKey: 'greeting',
        context: 'formal',
        reason: 'duplicate-requirement-mapping',
      },
    ]);

    const sharedKey = checkI18nextNestedContextBinding(
      makeInput({
        sourceOccurrences: [occurrence],
        targetOccurrences: [occurrence],
        requirements: [
          { namespace: 'common', baseKey: 'greeting', context: 'formal', resourceKey: 'shared' },
          { namespace: 'common', baseKey: 'greeting', context: 'casual', resourceKey: 'shared' },
        ],
        sourceInventory: [{ namespace: 'common', complete: true, keys: ['shared'] }],
        targetInventory: [{ namespace: 'common', complete: true, keys: ['shared'] }],
      }),
    );
    expect(sharedKey.status).toBe('inconclusive');
    expect(sharedKey.diagnostics).toEqual([
      {
        code: 'ambiguous-context-resolution',
        namespace: 'common',
        key: 'banner',
        callId: 'c1',
        targetNamespace: 'common',
        targetKey: 'greeting',
        resourceKey: 'shared',
        reason: 'shared-resource-key',
      },
    ]);
  });

  it('isolates identical keys in different namespaces', () => {
    const requirements: I18nextContextRequirement[] = [
      { namespace: 'billing', baseKey: 'status', context: 'formal', resourceKey: 'status_formal' },
      { namespace: 'billing', baseKey: 'status', context: 'casual', resourceKey: 'status_casual' },
      { namespace: 'account', baseKey: 'status', context: 'formal', resourceKey: 'status_formal' },
      { namespace: 'account', baseKey: 'status', context: 'casual', resourceKey: 'status_casual' },
    ];
    const sourceOccurrences: I18nextNestedContextOccurrence[] = [
      {
        callId: 'c1',
        namespace: 'billing',
        key: 'banner',
        targetNamespace: 'billing',
        targetKey: 'status',
        binding: { kind: 'forwarded', variable: 'tone' },
      },
      {
        callId: 'c1',
        namespace: 'account',
        key: 'banner',
        targetNamespace: 'account',
        targetKey: 'status',
        binding: { kind: 'forwarded', variable: 'tone' },
      },
    ];
    const targetOccurrences: I18nextNestedContextOccurrence[] = [
      sourceOccurrences[0]!,
      { ...sourceOccurrences[1]!, binding: { kind: 'literal', value: 'formal' } },
    ];
    const result = checkI18nextNestedContextBinding(
      makeInput({
        requirements,
        sourceOccurrences,
        targetOccurrences,
        sourceInventory: [
          { namespace: 'billing', complete: true, keys: ['status_formal', 'status_casual'] },
          { namespace: 'account', complete: true, keys: ['status_formal', 'status_casual'] },
        ],
        targetInventory: [
          { namespace: 'billing', complete: true, keys: ['status_formal'] },
          { namespace: 'account', complete: true, keys: ['status_formal', 'status_casual'] },
        ],
      }),
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'collapsed-context-variants',
        namespace: 'account',
        key: 'banner',
        callId: 'c1',
        targetNamespace: 'account',
        targetKey: 'status',
        contexts: ['casual', 'formal'],
        targetResourceKey: 'status_formal',
      },
      {
        code: 'context-binding-changed',
        namespace: 'account',
        key: 'banner',
        callId: 'c1',
        targetNamespace: 'account',
        targetKey: 'status',
        sourceBinding: { kind: 'forwarded', variable: 'tone' },
        targetBinding: { kind: 'literal', value: 'formal' },
      },
      {
        code: 'missing-context-variant',
        namespace: 'billing',
        key: 'banner',
        callId: 'c1',
        targetNamespace: 'billing',
        targetKey: 'status',
        context: 'casual',
        resourceKey: 'status_casual',
      },
    ]);
  });

  it('produces deterministic output regardless of input ordering and enforces input bounds', () => {
    const sourceA: I18nextNestedContextOccurrence = {
      callId: 'c1',
      namespace: 'common',
      key: 'a',
      targetNamespace: 'common',
      targetKey: 'greeting',
      binding: { kind: 'forwarded', variable: 'tone' },
    };
    const sourceB: I18nextNestedContextOccurrence = {
      callId: 'c2',
      namespace: 'common',
      key: 'b',
      targetNamespace: 'common',
      targetKey: 'farewell',
      binding: { kind: 'forwarded', variable: 'tone' },
    };
    const targetA: I18nextNestedContextOccurrence = {
      ...sourceA,
      binding: { kind: 'literal', value: 'formal' },
    };
    const input = makeInput({
      sourceOccurrences: [sourceB, sourceA],
      targetOccurrences: [targetA],
      contexts: ['formal', 'casual', 'formal'],
    });
    const first = checkI18nextNestedContextBinding(input);
    const second = checkI18nextNestedContextBinding({
      ...input,
      sourceOccurrences: [...input.sourceOccurrences].reverse(),
      requirements: [...input.requirements].reverse(),
      contexts: [...input.contexts].reverse(),
    });
    expect(second).toEqual(first);
    expect(first.diagnostics.some((d) => d.code === 'missing-target-occurrence')).toBe(true);

    expect(() =>
      checkI18nextNestedContextBinding(
        makeInput({
          contexts: Array.from(
            { length: I18NEXT_NESTED_CONTEXT_BINDING_LIMITS.maxContexts + 1 },
            (_, i) => `c${i}`,
          ),
        }),
      ),
    ).toThrow('resource limit');

    expect(() =>
      checkI18nextNestedContextBinding(
        makeInput({
          sourceOccurrences: [sourceA, sourceA],
          targetOccurrences: [sourceA],
        }),
      ),
    ).toThrow('duplicate call occurrence');
  });
});
