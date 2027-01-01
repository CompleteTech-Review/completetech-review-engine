import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { transformWorkflowContext } from '../src/workflow-transform.js';

const binding = { tenantId: 'tenant-1', runId: 'run-1', headSha: 'a'.repeat(40) };
const decoder = new TextDecoder('utf-8', { fatal: true });

function makeRequest(
  content: string,
  maxCharacters: number,
  transform: 'truncate' | 'redact' = 'truncate',
) {
  return {
    binding,
    node: {
      id: 'transform-1',
      type: 'context_transform' as const,
      dependsOn: ['source-1'],
      config: { transform, maxCharacters },
    },
    source: {
      binding,
      nodeId: 'source-1',
      content,
    },
  };
}

function assertRoundTrip(
  result: ReturnType<typeof transformWorkflowContext>,
  expectedContent: string,
  expectedTransform: 'truncate' | 'redact',
  expectedOmitted: boolean,
) {
  expect(result.content).toBe(expectedContent);

  const utf8Bytes = Buffer.from(result.content, 'utf8');
  expect(decoder.decode(utf8Bytes)).toBe(result.content);
  expect(utf8Bytes.length).toBe(Buffer.byteLength(result.content, 'utf8'));

  expect(result.metadata).toEqual({
    binding,
    nodeId: 'transform-1',
    predecessorId: 'source-1',
    transform: expectedTransform,
    omitted: expectedOmitted,
    byteLength: utf8Bytes.length,
    sha256: createHash('sha256').update(utf8Bytes).digest('hex'),
  });
}

const malformedCases = [
  { name: 'lone high surrogate at start', content: '\uD800abc', maxCharacters: 4 },
  { name: 'lone low surrogate at start', content: '\uDC00abc', maxCharacters: 4 },
  { name: 'lone high surrogate at cut', content: 'ab\uD800cd', maxCharacters: 3 },
  { name: 'lone low surrogate at cut', content: 'ab\uDC00cd', maxCharacters: 3 },
  { name: 'lone high surrogate at tail', content: 'abc\uD800', maxCharacters: 2 },
  { name: 'lone low surrogate at tail', content: 'abc\uDC00', maxCharacters: 2 },
  { name: 'lone high surrogate immediately at end', content: 'abc\uD800', maxCharacters: 4 },
  { name: 'lone low surrogate immediately at end', content: 'abc\uDC00', maxCharacters: 4 },
  { name: 'reversed surrogate pair', content: '\uDC08\uD83D', maxCharacters: 2 },
  {
    name: 'high surrogate followed by another high',
    content: '\uD83D\uD83D\uDC08',
    maxCharacters: 3,
  },
];

describe('workflow context transform UTF-8 round-trip', () => {
  describe('rejects malformed source text', () => {
    for (const fixture of malformedCases) {
      it(`rejects ${fixture.name} with invalid_transform`, () => {
        expect(() =>
          transformWorkflowContext(makeRequest(fixture.content, fixture.maxCharacters)),
        ).toThrowError(/^invalid_transform$/);
      });
    }

    it('rejects malformed source text before invoking the redactor', () => {
      const redactor = vi.fn(() => 'safe');
      expect(() =>
        transformWorkflowContext(makeRequest('\uD800secret', 10, 'redact'), redactor),
      ).toThrowError(/^invalid_transform$/);
      expect(redactor).not.toHaveBeenCalled();
    });
  });

  describe('rejects malformed redactor output', () => {
    for (const fixture of malformedCases) {
      it(`rejects redactor returning ${fixture.name} with redactor_failed`, () => {
        const redactor = vi.fn(() => fixture.content);
        expect(() =>
          transformWorkflowContext(
            makeRequest('valid input', fixture.maxCharacters, 'redact'),
            redactor,
          ),
        ).toThrowError(/^redactor_failed$/);
        expect(redactor).toHaveBeenCalledWith('valid input');
      });
    }
  });

  describe('accepts well-formed text and round-trips through UTF-8', () => {
    const acceptedCases = [
      {
        name: 'valid adjacent supplementary characters without truncation',
        content: '🐈🐕',
        maxCharacters: 4,
        expected: '🐈🐕',
        omitted: false,
      },
      {
        name: 'valid adjacent supplementary characters truncated on pair boundary',
        content: '🐈🐕',
        maxCharacters: 2,
        expected: '🐈',
        omitted: true,
      },
      {
        name: 'valid adjacent supplementary characters truncated inside second pair',
        content: '🐈🐕',
        maxCharacters: 3,
        expected: '🐈',
        omitted: true,
      },
      {
        name: 'explicit replacement character kept intact',
        content: 'a\uFFFD🐈b',
        maxCharacters: 10,
        expected: 'a\uFFFD🐈b',
        omitted: false,
      },
      {
        name: 'explicit replacement character at cut',
        content: 'a\uFFFD🐈',
        maxCharacters: 2,
        expected: 'a\uFFFD',
        omitted: true,
      },
      {
        name: 'empty source output',
        content: '',
        maxCharacters: 10,
        expected: '',
        omitted: false,
      },
      {
        name: 'multibyte BMP truncation (2-byte and 3-byte UTF-8)',
        content: 'é€z',
        maxCharacters: 2,
        expected: 'é€',
        omitted: true,
      },
      {
        name: 'leading supplementary character cut at 1 code unit produces empty output',
        content: '🐈',
        maxCharacters: 1,
        expected: '',
        omitted: true,
      },
    ];

    for (const fixture of acceptedCases) {
      it(`truncate: ${fixture.name}`, () => {
        const result = transformWorkflowContext(
          makeRequest(fixture.content, fixture.maxCharacters, 'truncate'),
        );
        assertRoundTrip(result, fixture.expected, 'truncate', fixture.omitted);
      });

      it(`redact: ${fixture.name}`, () => {
        const redactor = vi.fn(() => fixture.content);
        const result = transformWorkflowContext(
          makeRequest('source text', fixture.maxCharacters, 'redact'),
          redactor,
        );
        expect(redactor).toHaveBeenCalledWith('source text');
        assertRoundTrip(result, fixture.expected, 'redact', fixture.omitted);
      });
    }
  });
});
