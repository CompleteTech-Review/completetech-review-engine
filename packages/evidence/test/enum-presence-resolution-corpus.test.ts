import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  diffProtobufEnumPresence,
  type ProtobufEnumPresenceDiagnostic,
  type ProtobufEnumPresenceFieldInventory,
  type ProtobufEnumTypeInventory,
} from '../src/protobuf-enum-presence.js';

type EnumPresenceInput = {
  before: ProtobufEnumPresenceFieldInventory;
  after: ProtobufEnumPresenceFieldInventory;
  beforeEnums: ProtobufEnumTypeInventory;
  afterEnums: ProtobufEnumTypeInventory;
};

type DeterminateExpectation = {
  outcome: 'determinate';
  validatorVersion: string;
  status: 'compared';
  diagnostics: ProtobufEnumPresenceDiagnostic[];
};

type UnknownExpectation = {
  outcome: 'unknown';
  validatorVersion: string;
  status: 'inconclusive';
  uncertaintyCodes: string[];
  diagnostics: ProtobufEnumPresenceDiagnostic[];
};

type CorpusCase = {
  id: string;
  description: string;
  derivedFrom: string;
  input: EnumPresenceInput;
  expected: DeterminateExpectation | UnknownExpectation;
};

type CorpusFile = {
  version: number;
  cases: CorpusCase[];
};

type BaseFixture = EnumPresenceInput & {
  version: number;
  description: string;
};

const basePath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/enum-presence-resolution-corpus-v1/base.json',
    import.meta.url,
  ),
);
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/enum-presence-resolution-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

const baseFixture = JSON.parse(readFileSync(basePath, 'utf8')) as BaseFixture;
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusFile;

const expectedCaseIds = [
  'affected-enum-incomplete-after',
  'affected-enum-incomplete-before',
  'affected-enum-unresolved-after',
  'affected-field-unknown-syntax',
  'affected-message-incomplete-before',
  'enum-inventory-unknown-before',
  'field-inventory-incomplete-after',
  'real-oneof-presence-loss',
  'shared-short-name-clean-control',
  'shared-short-name-permuted-order',
  'shared-short-name-presence-loss',
  'unrelated-enum-incomplete',
  'unrelated-enum-unresolved-before',
  'unrelated-message-incomplete-after',
];

function reverseInput(input: EnumPresenceInput): EnumPresenceInput {
  return {
    before: {
      ...input.before,
      messages: [...input.before.messages]
        .reverse()
        .map((message) => ({ ...message, fields: [...message.fields].reverse() })),
    },
    after: {
      ...input.after,
      messages: [...input.after.messages]
        .reverse()
        .map((message) => ({ ...message, fields: [...message.fields].reverse() })),
    },
    beforeEnums: {
      ...input.beforeEnums,
      types: [...input.beforeEnums.types].reverse(),
    },
    afterEnums: {
      ...input.afterEnums,
      types: [...input.afterEnums.types].reverse(),
    },
  };
}

function diagnosticKey(caseId: string, diagnostic: ProtobufEnumPresenceDiagnostic): string {
  return JSON.stringify([
    caseId,
    diagnostic.code,
    'fullName' in diagnostic ? diagnostic.fullName : null,
    'fieldNumber' in diagnostic ? diagnostic.fieldNumber : null,
    'fieldName' in diagnostic ? diagnostic.fieldName : null,
    'enumType' in diagnostic ? diagnostic.enumType : null,
    'side' in diagnostic ? diagnostic.side : null,
    'beforePresence' in diagnostic ? diagnostic.beforePresence : null,
    'afterPresence' in diagnostic ? diagnostic.afterPresence : null,
    'beforeSource' in diagnostic ? diagnostic.beforeSource : null,
    'afterSource' in diagnostic ? diagnostic.afterSource : null,
    'source' in diagnostic ? diagnostic.source : null,
    diagnostic.evidenceLevel,
  ]);
}

function scoreDiagnostics(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = unmatched.indexOf(item);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function extractUncertaintyCodes(diagnostics: readonly ProtobufEnumPresenceDiagnostic[]): string[] {
  return [
    ...new Set(
      diagnostics
        .filter((diagnostic) => diagnostic.code !== 'lost-explicit-enum-presence')
        .map((diagnostic) => diagnostic.code),
    ),
  ].sort();
}

describe('enum presence resolution corpus v1', () => {
  it('replays all cases against independent labels, checks order invariance, and separates unknowns', () => {
    expect(baseFixture.version).toBe(1);
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    const baseline = corpus.cases.find((item) => item.id === 'shared-short-name-presence-loss');
    expect(baseline).toBeDefined();
    expect(baseline?.input).toEqual({
      before: baseFixture.before,
      after: baseFixture.after,
      beforeEnums: baseFixture.beforeEnums,
      afterEnums: baseFixture.afterEnums,
    });

    const expectedKeys: string[] = [];
    const actualKeys: string[] = [];
    const unknownCases: Array<{
      id: string;
      uncertaintyCodes: string[];
      survivingPresenceLosses: number;
    }> = [];

    for (const item of corpus.cases) {
      expect(item.derivedFrom, `${item.id}: derivedFrom`).toBe('base.json');
      const inputSnapshot = structuredClone(item.input);
      const result = diffProtobufEnumPresence(item.input);

      expect(item.input, `${item.id}: input must not be mutated`).toEqual(inputSnapshot);
      expect(result.validatorVersion, `${item.id}: validatorVersion`).toBe(
        item.expected.validatorVersion,
      );
      expect(result.status, `${item.id}: status`).toBe(item.expected.status);
      expect(result.diagnostics, `${item.id}: diagnostics`).toEqual(item.expected.diagnostics);

      const permuted = diffProtobufEnumPresence(reverseInput(item.input));
      expect(permuted, `${item.id}: descriptor order permutation`).toEqual(result);

      if (item.expected.outcome === 'unknown') {
        expect(extractUncertaintyCodes(result.diagnostics), `${item.id}: uncertaintyCodes`).toEqual(
          item.expected.uncertaintyCodes,
        );
        unknownCases.push({
          id: item.id,
          uncertaintyCodes: item.expected.uncertaintyCodes,
          survivingPresenceLosses: result.diagnostics.filter(
            (diagnostic) => diagnostic.code === 'lost-explicit-enum-presence',
          ).length,
        });
        continue;
      }

      for (const diagnostic of item.expected.diagnostics) {
        expectedKeys.push(diagnosticKey(item.id, diagnostic));
      }
      for (const diagnostic of result.diagnostics) {
        actualKeys.push(diagnosticKey(item.id, diagnostic));
      }
    }

    const metrics = scoreDiagnostics(expectedKeys, actualKeys);
    console.info('Enum presence resolution corpus scores', { ...metrics, unknownCases });

    expect(metrics).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownCases).toEqual([
      {
        id: 'affected-enum-incomplete-before',
        uncertaintyCodes: ['incomplete-enum'],
        survivingPresenceLosses: 0,
      },
      {
        id: 'affected-enum-incomplete-after',
        uncertaintyCodes: ['incomplete-enum'],
        survivingPresenceLosses: 0,
      },
      {
        id: 'unrelated-enum-incomplete',
        uncertaintyCodes: ['incomplete-enum'],
        survivingPresenceLosses: 1,
      },
      {
        id: 'affected-enum-unresolved-after',
        uncertaintyCodes: ['unresolved-enum-type'],
        survivingPresenceLosses: 0,
      },
      {
        id: 'unrelated-enum-unresolved-before',
        uncertaintyCodes: ['unresolved-enum-type'],
        survivingPresenceLosses: 1,
      },
      {
        id: 'field-inventory-incomplete-after',
        uncertaintyCodes: ['inventory-incomplete'],
        survivingPresenceLosses: 0,
      },
      {
        id: 'enum-inventory-unknown-before',
        uncertaintyCodes: ['enum-inventory-unknown'],
        survivingPresenceLosses: 0,
      },
      {
        id: 'affected-message-incomplete-before',
        uncertaintyCodes: ['incomplete-message'],
        survivingPresenceLosses: 0,
      },
      {
        id: 'unrelated-message-incomplete-after',
        uncertaintyCodes: ['incomplete-message'],
        survivingPresenceLosses: 1,
      },
      {
        id: 'affected-field-unknown-syntax',
        uncertaintyCodes: ['unavailable-syntax'],
        survivingPresenceLosses: 0,
      },
    ]);
  });

  it('fails scoring when a positive is missed or a spurious diagnostic is introduced', () => {
    const determinateCases = corpus.cases.filter(
      (item): item is CorpusCase & { expected: DeterminateExpectation } =>
        item.expected.outcome === 'determinate',
    );
    const expectedKeys = determinateCases.flatMap((item) =>
      item.expected.diagnostics.map((diagnostic) => diagnosticKey(item.id, diagnostic)),
    );
    const actualKeys = determinateCases.flatMap((item) =>
      diffProtobufEnumPresence(item.input).diagnostics.map((diagnostic) =>
        diagnosticKey(item.id, diagnostic),
      ),
    );

    const missedPositive = actualKeys.slice(1);
    expect(scoreDiagnostics(expectedKeys, missedPositive)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 2 / 3,
    });

    const spuriousResult = [
      ...actualKeys,
      diagnosticKey('shared-short-name-clean-control', {
        code: 'lost-explicit-enum-presence',
        fullName: 'beta.v1.Invoice',
        fieldNumber: 1,
        fieldName: 'invoice_status',
        enumType: 'beta.v1.Status',
        beforePresence: 'explicit',
        afterPresence: 'implicit',
        beforeSource: { file: 'proto/beta/v1/invoice.proto', line: 10 },
        afterSource: { file: 'proto/beta/v1/invoice.proto', line: 10 },
        evidenceLevel: 'static_tool',
      }),
    ];
    expect(scoreDiagnostics(expectedKeys, spuriousResult)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 0,
      precision: 0.75,
      recall: 1,
    });
  });
});
