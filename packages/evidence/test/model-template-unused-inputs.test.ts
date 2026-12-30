import { describe, expect, it } from 'vitest';
import {
  compareModelTemplateUnusedInputs,
  type ModelTemplateSnapshot,
} from '../src/model-template-unused-inputs.js';

const declaration = (name: string, templateId = 'review', line = 12) => ({
  templateId,
  source: { file: 'src/review.ts', line },
  name,
  required: false,
});
const site = (siteId: string, names: readonly string[], line = 20) => ({
  siteId,
  templateId: 'review',
  source: { file: 'src/caller.ts', line },
  names,
  complete: true,
  dynamic: false,
});
const snapshot = (
  declarations: ModelTemplateSnapshot['declarations'],
  bindings: ModelTemplateSnapshot['bindings'],
): ModelTemplateSnapshot => ({ complete: true, declarations, bindings });

describe('model template newly unused inputs', () => {
  it('reports an input made stale by removing an optional variable from a retained template', () => {
    const result = compareModelTemplateUnusedInputs(
      snapshot(
        [declaration('context'), declaration('region')],
        [site('call-a', ['context', 'region'])],
      ),
      snapshot([declaration('context')], [site('call-a', ['context', 'region'])]),
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'newly-unused-input',
          templateId: 'review',
          siteId: 'call-a',
          templateSource: { file: 'src/review.ts', line: 12 },
          bindingSource: { file: 'src/caller.ts', line: 20 },
          name: 'region',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not report a synchronized caller update or an input already unused before', () => {
    const before = snapshot(
      [declaration('context'), declaration('region')],
      [site('updated', ['context', 'region']), site('already-unused', ['legacy'])],
    );
    const after = snapshot(
      [declaration('context')],
      [site('updated', ['context']), site('already-unused', ['legacy'])],
    );
    expect(compareModelTemplateUnusedInputs(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('does not report intentionally removed bindings', () => {
    const before = snapshot([declaration('region')], [site('call-a', ['region'])]);
    const after = snapshot([], [site('call-a', [])]);
    expect(compareModelTemplateUnusedInputs(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('keeps duplicate names in different templates scoped independently', () => {
    const before = snapshot(
      [declaration('input', 'alpha'), declaration('input', 'beta')],
      [site('alpha-call', ['input']), { ...site('beta-call', ['input']), templateId: 'beta' }],
    );
    const after = snapshot(
      [declaration('input', 'alpha')],
      [site('alpha-call', ['input']), { ...site('beta-call', ['input']), templateId: 'beta' }],
    );
    expect(compareModelTemplateUnusedInputs(before, after).diagnostics).toEqual([
      expect.objectContaining({
        code: 'newly-unused-input',
        templateId: 'beta',
        siteId: 'beta-call',
        name: 'input',
      }),
    ]);
  });

  it('uses stable binding site identity when source lines move', () => {
    const result = compareModelTemplateUnusedInputs(
      snapshot([declaration('region', 'review', 12)], [site('call-a', ['region'], 20)]),
      snapshot([], [site('call-a', ['region'], 44)]),
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'newly-unused-input',
        bindingSource: { file: 'src/caller.ts', line: 44 },
        siteId: 'call-a',
      }),
    ]);
  });

  it('returns inconclusive for dynamic or incomplete binding evidence', () => {
    const before = snapshot([declaration('region')], [site('call-a', ['region'])]);
    for (const binding of [
      { ...site('call-a', ['region']), dynamic: true },
      { ...site('call-a', ['region']), complete: false },
    ]) {
      expect(compareModelTemplateUnusedInputs(before, snapshot([], [binding]))).toMatchObject({
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });
});
