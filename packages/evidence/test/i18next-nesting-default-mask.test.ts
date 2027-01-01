import { describe, expect, it } from 'vitest';
import {
  I18NEXT_NESTING_DEFAULT_MASK_VERSION,
  detectI18nextNestingDefaultMask as detect,
  type I18nextNestingDefaultMaskCandidate,
  type I18nextNestingDefaultMaskEdge,
  type I18nextNestingDefaultMaskKey,
  type I18nextNestingDefaultMaskNamespace,
} from '../src/i18next-nesting-default-mask.js';

const key = (
  locale: string,
  namespace: string,
  ...keyPath: string[]
): I18nextNestingDefaultMaskKey => ({
  locale,
  namespace,
  keyPath,
});

const cand = (locale: string, namespace: string): I18nextNestingDefaultMaskCandidate => ({
  locale,
  namespace,
});

const ns = (
  locale: string,
  namespace: string,
  keys: readonly (readonly string[])[],
  complete = true,
): I18nextNestingDefaultMaskNamespace => ({
  locale,
  namespace,
  keys,
  complete,
});

const edge = (
  from: I18nextNestingDefaultMaskKey,
  target: I18nextNestingDefaultMaskKey,
  fallbackCandidates: readonly I18nextNestingDefaultMaskCandidate[],
  defaultValue: 'none' | 'empty' | 'literal',
  callId?: string,
): I18nextNestingDefaultMaskEdge => ({
  from,
  target,
  fallbackCandidates,
  defaultValue,
  ...(callId !== undefined ? { callId } : {}),
});

describe('i18next nesting default mask detection', () => {
  it('detects a retained call masked by an explicit literal default after a resource edit', () => {
    const from = key('fr', 'screen', 'heading');
    const target = key('fr', 'billing', 'title');
    const candidates = [cand('fr', 'billing'), cand('en', 'billing')];
    const call = edge(from, target, candidates, 'literal');

    const result = detect({
      before: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', [['title']]), ns('en', 'billing', [['other']])],
        edges: [call],
      },
      after: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', []), ns('en', 'billing', [['other']])],
        edges: [call],
      },
    });

    expect(result.validatorVersion).toBe(I18NEXT_NESTING_DEFAULT_MASK_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('checked');
    expect(result.findings).toEqual([
      {
        from,
        target,
        status: 'masked-by-default',
        defaultValue: 'literal',
        beforeResolvedCandidate: cand('fr', 'billing'),
      },
    ]);
  });

  it('distinguishes empty defaults and missing keys with no default', () => {
    const fromEmpty = key('fr', 'screen', 'emptyLabel');
    const targetEmpty = key('fr', 'billing', 'emptyLabel');
    const fromNone = key('fr', 'screen', 'noDefault');
    const targetNone = key('fr', 'billing', 'noDefault');
    const candidates = [cand('fr', 'billing')];

    const result = detect({
      before: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', [['emptyLabel'], ['noDefault']])],
        edges: [
          edge(fromEmpty, targetEmpty, candidates, 'empty'),
          edge(fromNone, targetNone, candidates, 'none'),
        ],
      },
      after: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', [])],
        edges: [
          edge(fromEmpty, targetEmpty, candidates, 'empty'),
          edge(fromNone, targetNone, candidates, 'none'),
        ],
      },
    });

    expect(result.status).toBe('checked');
    expect(result.findings).toEqual([
      {
        from: fromEmpty,
        target: targetEmpty,
        status: 'empty-default-fallback',
        defaultValue: 'empty',
        beforeResolvedCandidate: cand('fr', 'billing'),
      },
      {
        from: fromNone,
        target: targetNone,
        status: 'missing-no-default',
        defaultValue: 'none',
        beforeResolvedCandidate: cand('fr', 'billing'),
      },
    ]);
  });

  it('treats a resource hit in a later locale as resolved rather than masked', () => {
    const from = key('fr-CA', 'screen', 'heading');
    const target = key('fr-CA', 'billing', 'title');
    const candidates = [cand('fr-CA', 'billing'), cand('fr', 'billing'), cand('en', 'billing')];
    const call = edge(from, target, candidates, 'literal');

    const result = detect({
      before: {
        inventoryComplete: true,
        namespaces: [
          ns('fr-CA', 'billing', [['title']]),
          ns('fr', 'billing', [['title']]),
          ns('en', 'billing', [['title']]),
        ],
        edges: [call],
      },
      after: {
        inventoryComplete: true,
        namespaces: [
          ns('fr-CA', 'billing', []),
          ns('fr', 'billing', []),
          ns('en', 'billing', [['title']]),
        ],
        edges: [call],
      },
    });

    expect(result.status).toBe('checked');
    expect(result.findings).toEqual([
      {
        from,
        target,
        status: 'resolved-resource',
        beforeResolvedCandidate: cand('fr-CA', 'billing'),
        afterResolvedCandidate: cand('en', 'billing'),
        afterCandidateIndex: 2,
      },
    ]);
  });

  it('keeps dynamic keys and incomplete inventories inconclusive', () => {
    const fromDynamic = key('fr', 'screen', 'dynamic');
    const fromIncomplete = key('fr', 'screen', 'incomplete');
    const targetIncomplete = key('fr', 'billing', 'title');
    const candidates = [cand('fr', 'billing'), cand('en', 'billing')];

    const result = detect({
      before: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', [['title']]), ns('en', 'billing', [['title']])],
        edges: [
          { from: fromDynamic, kind: 'dynamic', defaultValue: 'literal' },
          edge(fromIncomplete, targetIncomplete, candidates, 'literal'),
        ],
      },
      after: {
        inventoryComplete: false,
        namespaces: [ns('fr', 'billing', [], false)],
        edges: [
          { from: fromDynamic, kind: 'dynamic', defaultValue: 'literal' },
          edge(fromIncomplete, targetIncomplete, candidates, 'literal'),
        ],
      },
    });

    expect(result.status).toBe('inconclusive');
    expect(result.findings).toEqual([
      {
        from: fromDynamic,
        status: 'inconclusive',
        reason: 'dynamic-key',
      },
      {
        from: fromIncomplete,
        target: targetIncomplete,
        status: 'inconclusive',
        reason: 'incomplete-inventory',
      },
    ]);
  });

  it('does not flag calls that were already relying on defaults before the edit', () => {
    const from = key('fr', 'screen', 'heading');
    const target = key('fr', 'billing', 'title');
    const call = edge(from, target, [cand('fr', 'billing')], 'literal');

    const result = detect({
      before: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', [])],
        edges: [call],
      },
      after: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', [])],
        edges: [call],
      },
    });

    expect(result.status).toBe('checked');
    expect(result.findings).toEqual([
      {
        from,
        target,
        status: 'already-default',
        defaultValue: 'literal',
      },
    ]);
  });

  it('keeps identical key names distinct across namespaces', () => {
    const fromBilling = key('fr', 'screen', 'billingTitle');
    const targetBilling = key('fr', 'billing', 'title');
    const fromCommon = key('fr', 'screen', 'commonTitle');
    const targetCommon = key('fr', 'common', 'title');

    const result = detect({
      before: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', [['title']]), ns('fr', 'common', [['title']])],
        edges: [
          edge(fromBilling, targetBilling, [cand('fr', 'billing')], 'literal'),
          edge(fromCommon, targetCommon, [cand('fr', 'common')], 'literal'),
        ],
      },
      after: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', []), ns('fr', 'common', [['title']])],
        edges: [
          edge(fromBilling, targetBilling, [cand('fr', 'billing')], 'literal'),
          edge(fromCommon, targetCommon, [cand('fr', 'common')], 'literal'),
        ],
      },
    });

    expect(result.findings).toEqual([
      {
        from: fromBilling,
        target: targetBilling,
        status: 'masked-by-default',
        defaultValue: 'literal',
        beforeResolvedCandidate: cand('fr', 'billing'),
      },
      {
        from: fromCommon,
        target: targetCommon,
        status: 'resolved-resource',
        beforeResolvedCandidate: cand('fr', 'common'),
        afterResolvedCandidate: cand('fr', 'common'),
        afterCandidateIndex: 0,
      },
    ]);
  });

  it('handles fallback reordering and ignores input ordering', () => {
    const from = key('fr', 'screen', 'heading');
    const target = key('fr', 'billing', 'title');
    const beforeCall = edge(
      from,
      target,
      [cand('fr', 'billing'), cand('en', 'billing')],
      'literal',
    );
    const afterCall = edge(from, target, [cand('en', 'billing'), cand('fr', 'billing')], 'literal');

    const input = {
      before: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', [['title']]), ns('en', 'billing', [['title']])],
        edges: [beforeCall],
      },
      after: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', [['title']]), ns('en', 'billing', [['title']])],
        edges: [afterCall],
      },
    };

    const result = detect(input);
    expect(result.findings).toEqual([
      {
        from,
        target,
        status: 'resolved-resource',
        beforeResolvedCandidate: cand('fr', 'billing'),
        afterResolvedCandidate: cand('en', 'billing'),
        afterCandidateIndex: 0,
      },
    ]);
    expect(
      detect({
        before: {
          ...input.before,
          namespaces: [...input.before.namespaces].reverse(),
        },
        after: {
          ...input.after,
          namespaces: [...input.after.namespaces].reverse(),
        },
      }),
    ).toEqual(result);
  });

  it('reports every affected caller independently when multiple callers share a target', () => {
    const callerA = key('fr', 'checkout', 'label');
    const callerB = key('fr', 'invoice', 'label');
    const target = key('fr', 'billing', 'title');
    const candidates = [cand('fr', 'billing')];

    const result = detect({
      before: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', [['title']])],
        edges: [
          edge(callerB, target, candidates, 'literal'),
          edge(callerA, target, candidates, 'literal'),
        ],
      },
      after: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', [])],
        edges: [
          edge(callerA, target, candidates, 'literal'),
          edge(callerB, target, candidates, 'literal'),
        ],
      },
    });

    expect(result.findings).toEqual([
      {
        from: callerA,
        target,
        status: 'masked-by-default',
        defaultValue: 'literal',
        beforeResolvedCandidate: cand('fr', 'billing'),
      },
      {
        from: callerB,
        target,
        status: 'masked-by-default',
        defaultValue: 'literal',
        beforeResolvedCandidate: cand('fr', 'billing'),
      },
    ]);
  });

  it('treats a translated value identical to the default as a resource hit without disclosing text', () => {
    const from = key('fr', 'screen', 'heading');
    const target = key('fr', 'billing', 'title');
    const call = edge(from, target, [cand('fr', 'billing')], 'literal');

    // Resource presence is modeled without translation or default text strings.
    const result = detect({
      before: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', [['title']])],
        edges: [call],
      },
      after: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', [['title']])],
        edges: [call],
      },
    });

    expect(result.status).toBe('checked');
    expect(result.findings).toEqual([
      {
        from,
        target,
        status: 'resolved-resource',
        beforeResolvedCandidate: cand('fr', 'billing'),
        afterResolvedCandidate: cand('fr', 'billing'),
        afterCandidateIndex: 0,
      },
    ]);
  });

  it('ignores non-retained calls and rejects duplicate declarations', () => {
    const from = key('fr', 'screen', 'heading');
    const removed = key('fr', 'screen', 'removed');
    const added = key('fr', 'screen', 'added');
    const target = key('fr', 'billing', 'title');
    const candidates = [cand('fr', 'billing')];

    const result = detect({
      before: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', [['title']])],
        edges: [
          edge(from, target, candidates, 'literal'),
          edge(removed, target, candidates, 'literal'),
        ],
      },
      after: {
        inventoryComplete: true,
        namespaces: [ns('fr', 'billing', [])],
        edges: [
          edge(from, target, candidates, 'literal'),
          edge(added, target, candidates, 'literal'),
        ],
      },
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.from).toEqual(from);

    const dupNs = ns('fr', 'billing', [['title']]);
    const dupEdge = edge(from, target, candidates, 'literal');
    expect(() =>
      detect({
        before: { inventoryComplete: true, namespaces: [dupNs, dupNs], edges: [dupEdge] },
        after: { inventoryComplete: true, namespaces: [], edges: [dupEdge] },
      }),
    ).toThrow();
    expect(() =>
      detect({
        before: {
          inventoryComplete: true,
          namespaces: [ns('fr', 'billing', [['title'], ['title']])],
          edges: [dupEdge],
        },
        after: { inventoryComplete: true, namespaces: [], edges: [dupEdge] },
      }),
    ).toThrow();
    expect(() =>
      detect({
        before: { inventoryComplete: true, namespaces: [dupNs], edges: [dupEdge, dupEdge] },
        after: { inventoryComplete: true, namespaces: [], edges: [dupEdge] },
      }),
    ).toThrow();
    expect(() =>
      detect({
        before: {
          inventoryComplete: true,
          namespaces: [dupNs],
          edges: [edge(from, target, [cand('fr', 'billing'), cand('fr', 'billing')], 'literal')],
        },
        after: { inventoryComplete: true, namespaces: [], edges: [dupEdge] },
      }),
    ).toThrow();
  });
});
