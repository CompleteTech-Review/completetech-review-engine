import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { transformWorkflowContext } from '../src/workflow-transform.js';

const binding = { tenantId: 'tenant', runId: 'run', headSha: 'a'.repeat(40) };
const node = {
  id: 'transform',
  type: 'context_transform',
  dependsOn: ['previous'],
  config: { transform: 'truncate', maxCharacters: 3 },
};
const source = { binding, nodeId: 'previous', content: 'a🐈bc' };
const request = { binding, node, source };

describe('workflow context transform', () => {
  it('preserves the prefix without splitting surrogate pairs and hashes exact UTF-8 output', () => {
    const original = structuredClone(request);
    const result = transformWorkflowContext(request);
    expect(result.content).toBe('a🐈');
    expect(result.metadata).toEqual({
      binding,
      nodeId: 'transform',
      predecessorId: 'previous',
      transform: 'truncate',
      omitted: true,
      byteLength: 5,
      sha256: createHash('sha256').update('a🐈').digest('hex'),
    });
    expect(transformWorkflowContext(request)).toEqual(result);
    expect(request).toEqual(original);
    expect(JSON.stringify(result.metadata)).not.toContain(source.content);
    expect(
      transformWorkflowContext({
        ...request,
        node: { ...node, config: { ...node.config, maxCharacters: 2 } },
      }).content,
    ).toBe('a');
    expect(
      transformWorkflowContext({ ...request, source: { ...source, content: '' } }).metadata.omitted,
    ).toBe(false);
    expect(
      transformWorkflowContext({ ...request, source: { ...source, content: 'é' } }).metadata
        .byteLength,
    ).toBe(2);
  });
  it('requires a trusted redactor and applies the output limit after redaction', () => {
    const redaction = {
      ...request,
      node: { ...node, config: { transform: 'redact', maxCharacters: 3 } },
    };
    expect(() => transformWorkflowContext(redaction)).toThrow('redactor_unavailable');
    const redactor = vi.fn(() => 'x🐈long');
    const result = transformWorkflowContext(redaction, redactor);
    expect(redactor).toHaveBeenCalledWith(source.content);
    expect(result.content).toBe('x🐈');
    expect(result.metadata.omitted).toBe(true);
    expect(transformWorkflowContext(redaction, () => 'x🐈long')).toEqual(result);
    expect(() => transformWorkflowContext(redaction, () => 'x'.repeat(8_388_609))).toThrowError(
      /^redactor_failed$/,
    );
    expect(transformWorkflowContext(redaction, () => '').metadata.omitted).toBe(false);
    expect(() =>
      transformWorkflowContext(redaction, () => {
        throw new Error(source.content);
      }),
    ).toThrowError(/^redactor_failed$/);
    expect(() => transformWorkflowContext(redaction, () => 3 as never)).toThrowError(
      /^redactor_failed$/,
    );
  });
  it('rejects mismatched identities and invalid inputs before invoking a redactor', () => {
    const redact = { ...node, config: { transform: 'redact', maxCharacters: 3 } };
    const redactor = vi.fn(() => 'safe');
    for (const bad of [
      { ...request, binding: { ...binding, tenantId: 'other' } },
      { ...request, binding: { ...binding, runId: 'other' } },
      { ...request, binding: { ...binding, headSha: 'b'.repeat(40) } },
      { ...request, source: { ...source, nodeId: 'other' } },
      { ...request, node: { ...redact, dependsOn: [] } },
      { ...request, node: { ...redact, dependsOn: ['previous', 'other'] } },
      { ...request, node: { ...redact, id: 'previous' } },
      { ...request, node: { ...redact, config: { ...redact.config, maxCharacters: 0 } } },
      { ...request, source: { ...source, content: 'x'.repeat(8_388_609) } },
    ]) {
      expect(() =>
        transformWorkflowContext(
          {
            ...bad,
            node:
              bad.node.type === 'context_transform' && bad.node.config.transform === 'truncate'
                ? { ...bad.node, config: { ...bad.node.config, transform: 'redact' } }
                : bad.node,
          },
          redactor,
        ),
      ).toThrow();
    }
    expect(redactor).not.toHaveBeenCalled();
  });
});
