import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { FusionRubricInput, FusionTurnRequest } from '../src/fusion-rubric-runner.js';
import { runFusionTurnProjection } from '../src/fusion-turn-projection.js';

const MAX_REQUEST_BYTES = 256 * 1024;
const headSha = 'a'.repeat(40);

const manifest = (key: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../schemas/specialists/agent-${key}.v1.json`, import.meta.url),
      'utf8',
    ),
  );

const makeFinding = (agentId: string) => ({
  id: `${agentId}-finding`,
  fingerprint: `${agentId}-fingerprint`,
  agentId,
  title: `${agentId} finding`,
  body: 'Synthetic evidence.',
  severity: 'medium',
  evidenceLevel: 'static_tool',
  confidence: 0.9,
  file: 'src/example.ts',
  line: 3,
  status: 'open',
  headSha,
});

const reorderedResponse = () => ({
  results: [
    { agentId: 'test-pilot', status: 'success' as const },
    { agentId: 'clean-code', status: 'success' as const },
  ],
  findings: [
    { owner: 'test-pilot', finding: makeFinding('test-pilot') },
    { owner: 'clean-code', finding: makeFinding('clean-code') },
  ],
});

const serializedBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

const createBaseInput = (
  sharedContext: string,
  cleanCodeRubric: string,
  testPilotRubric: string,
): FusionRubricInput => {
  const manifests = [manifest('clean-code'), manifest('test-pilot')];
  return {
    manifests,
    mandatory: [],
    risk: 'low',
    sharedContext,
    rubrics: [
      {
        agentKey: manifests[0].key,
        ref: manifests[0].rubricRef,
        text: cleanCodeRubric,
      },
      {
        agentKey: manifests[1].key,
        ref: manifests[1].rubricRef,
        text: testPilotRubric,
      },
    ],
  };
};

// Multibyte UTF-8 text, quotes and backslashes split across sharedContext and member rubrics.
const SEED_SHARED_CONTEXT = 'diff header "café" \\ path\\to\\file 中';
const SEED_CLEAN_CODE_RUBRIC = 'clean-code rubric "strict" \\ résumé λ';
const SEED_TEST_PILOT_RUBRIC = 'test-pilot rubric "coverage" \\ path\\spec 日本語';

async function captureSeedRequest(): Promise<FusionTurnRequest> {
  const seedInput = createBaseInput(
    SEED_SHARED_CONTEXT,
    SEED_CLEAN_CODE_RUBRIC,
    SEED_TEST_PILOT_RUBRIC,
  );
  let captured: FusionTurnRequest | undefined;
  await runFusionTurnProjection(seedInput, headSha, async (request) => {
    captured = request;
    return reorderedResponse();
  });
  if (!captured) throw new Error('Failed to capture synthetic request');
  return captured;
}

function buildSizedInput(seedBytes: number, targetBytes: number): FusionRubricInput {
  const paddingBytes = targetBytes - seedBytes;
  if (paddingBytes < 0) throw new Error(`Seed already exceeds target by ${-paddingBytes} bytes`);
  // ASCII 'a' occupies 1 byte in UTF-8 and requires no JSON escaping.
  const padding = 'a'.repeat(paddingBytes);
  const sharedPad = Math.floor(paddingBytes / 2);
  const rubricPad = Math.floor((paddingBytes - sharedPad) / 2);
  const remainderPad = paddingBytes - sharedPad - rubricPad;
  expect(sharedPad + rubricPad + remainderPad).toBe(padding.length);

  return createBaseInput(
    `${SEED_SHARED_CONTEXT}${'a'.repeat(sharedPad)}`,
    `${SEED_CLEAN_CODE_RUBRIC}${'b'.repeat(rubricPad)}`,
    `${SEED_TEST_PILOT_RUBRIC}${'c'.repeat(remainderPad)}`,
  );
}

describe('fusion request encoding boundary', () => {
  it.each([
    ['one byte below limit', MAX_REQUEST_BYTES - 1],
    ['exact limit', MAX_REQUEST_BYTES],
  ])(
    'accepts a request %s with multibyte and escaped text and splits reordered findings',
    async (_label, targetBytes) => {
      const seedRequest = await captureSeedRequest();
      const input = buildSizedInput(serializedBytes(seedRequest), targetBytes);
      let captured: FusionTurnRequest | undefined;
      const turn = vi.fn(async (request: FusionTurnRequest) => {
        captured = request;
        return reorderedResponse();
      });

      const projected = await runFusionTurnProjection(input, headSha, turn);

      expect(turn).toHaveBeenCalledOnce();
      expect(captured).toBeDefined();
      expect(serializedBytes(captured)).toBe(targetBytes);
      expect(captured!.sharedContext.startsWith(SEED_SHARED_CONTEXT)).toBe(true);
      expect(captured!.sections[0]!.rubric.startsWith(SEED_CLEAN_CODE_RUBRIC)).toBe(true);
      expect(captured!.sections[1]!.rubric.startsWith(SEED_TEST_PILOT_RUBRIC)).toBe(true);

      expect(projected.map(({ agentId, status }) => [agentId, status])).toEqual([
        ['clean-code', 'success'],
        ['test-pilot', 'success'],
      ]);
      expect(projected[0]!.findings).toEqual([makeFinding('clean-code')]);
      expect(projected[1]!.findings).toEqual([makeFinding('test-pilot')]);
    },
  );

  it('rejects a request one byte above the limit with zero calls and no partial projection', async () => {
    const seedRequest = await captureSeedRequest();
    const targetBytes = MAX_REQUEST_BYTES + 1;
    const input = buildSizedInput(serializedBytes(seedRequest), targetBytes);

    // Reconstruct the exact request shape from the captured template to prove the byte count.
    const expectedRequest: FusionTurnRequest = {
      instructions: seedRequest.instructions,
      sharedContext: input.sharedContext,
      sections: seedRequest.sections.map((section, index) => ({
        ...section,
        rubric: input.rubrics[index]!.text,
      })),
    };
    expect(serializedBytes(expectedRequest)).toBe(targetBytes);

    let projection: unknown;
    const turn = vi.fn(async () => reorderedResponse());

    await expect(
      runFusionTurnProjection(input, headSha, turn).then((result) => {
        projection = result;
        return result;
      }),
    ).rejects.toThrow('Fusion input exceeds byte limit');

    expect(turn).not.toHaveBeenCalled();
    expect(projection).toBeUndefined();
  });

  it('rejects a request whose serialized character count fits but UTF-8 bytes exceed the limit', async () => {
    const seedRequest = await captureSeedRequest();
    // Each CJK character is 1 UTF-16 code unit in JSON.stringify output but 3 UTF-8 bytes.
    const sharedContext = `${SEED_SHARED_CONTEXT}${'中'.repeat(100_000)}`;
    const input = createBaseInput(sharedContext, SEED_CLEAN_CODE_RUBRIC, SEED_TEST_PILOT_RUBRIC);
    const expectedRequest: FusionTurnRequest = {
      instructions: seedRequest.instructions,
      sharedContext: input.sharedContext,
      sections: seedRequest.sections.map((section, index) => ({
        ...section,
        rubric: input.rubrics[index]!.text,
      })),
    };

    const json = JSON.stringify(expectedRequest);
    expect(json.length).toBeLessThan(MAX_REQUEST_BYTES);
    expect(Buffer.byteLength(json, 'utf8')).toBeGreaterThan(MAX_REQUEST_BYTES);

    let projection: unknown;
    const turn = vi.fn(async () => reorderedResponse());

    await expect(
      runFusionTurnProjection(input, headSha, turn).then((result) => {
        projection = result;
        return result;
      }),
    ).rejects.toThrow('Fusion input exceeds byte limit');

    expect(turn).not.toHaveBeenCalled();
    expect(projection).toBeUndefined();
  });

  it('rejects a request whose raw unescaped bytes fit but JSON escaping pushes it over the limit', async () => {
    const seedRequest = await captureSeedRequest();
    // Quotes and backslashes are 1 byte unescaped and 2 bytes after JSON escaping.
    const escapedSegment = '"\\'.repeat(70_000);
    const input = createBaseInput(
      `${SEED_SHARED_CONTEXT}${escapedSegment}`,
      SEED_CLEAN_CODE_RUBRIC,
      SEED_TEST_PILOT_RUBRIC,
    );
    const expectedRequest: FusionTurnRequest = {
      instructions: seedRequest.instructions,
      sharedContext: input.sharedContext,
      sections: seedRequest.sections.map((section, index) => ({
        ...section,
        rubric: input.rubrics[index]!.text,
      })),
    };

    const rawBytes =
      Buffer.byteLength(expectedRequest.instructions, 'utf8') +
      Buffer.byteLength(expectedRequest.sharedContext, 'utf8') +
      expectedRequest.sections.reduce(
        (sum, section) =>
          sum +
          Buffer.byteLength(section.agentKey, 'utf8') +
          Buffer.byteLength(section.rubricRef.key, 'utf8') +
          Buffer.byteLength(section.rubricRef.version, 'utf8') +
          Buffer.byteLength(section.rubric, 'utf8') +
          Buffer.byteLength(section.instruction, 'utf8'),
        0,
      );
    expect(rawBytes).toBeLessThan(MAX_REQUEST_BYTES);
    expect(serializedBytes(expectedRequest)).toBeGreaterThan(MAX_REQUEST_BYTES);

    let projection: unknown;
    const turn = vi.fn(async () => reorderedResponse());

    await expect(
      runFusionTurnProjection(input, headSha, turn).then((result) => {
        projection = result;
        return result;
      }),
    ).rejects.toThrow('Fusion input exceeds byte limit');

    expect(turn).not.toHaveBeenCalled();
    expect(projection).toBeUndefined();
  });
});
