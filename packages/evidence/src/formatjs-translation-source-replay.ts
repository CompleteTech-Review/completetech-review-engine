import {
  compareFormatJsPlaceholders,
  type FormatJsMessageObservation,
  type FormatJsParityResult,
} from './formatjs-placeholder-parity.js';
import {
  compareFormatJsTranslationKeyDrift,
  type FormatJsDefaultMessage,
  type FormatJsSourceCatalog,
  type FormatJsTranslation,
  type FormatJsTranslationKeyDriftResult,
} from './formatjs-translation-key-drift.js';

/** Joins source revision and placeholder evidence for caller-bound locale catalogs. */
export const FORMATJS_TRANSLATION_SOURCE_REPLAY_VERSION = '1.0.0';

export interface FormatJsTranslationSourceReplayTarget {
  readonly locale: string;
  readonly messages: readonly FormatJsTranslation[];
  readonly observations: readonly FormatJsMessageObservation[];
  readonly complete: boolean;
}

export interface FormatJsTranslationSourceReplayInput {
  readonly source: FormatJsSourceCatalog;
  readonly sourceObservations: readonly FormatJsMessageObservation[];
  readonly sourceComplete: boolean;
  readonly targets: readonly FormatJsTranslationSourceReplayTarget[];
}

export type FormatJsReplayPairEvidence =
  'current-compatible' | 'stale' | 'unavailable' | 'structurally-incompatible';

export interface FormatJsTranslationSourceReplayPair {
  readonly locale: string;
  readonly messageId: string;
  readonly sourceRevision: 'current' | 'stale' | 'unavailable';
  readonly placeholderParity: 'compatible' | 'incompatible' | 'unavailable';
  readonly evidence: FormatJsReplayPairEvidence;
}

export interface FormatJsTranslationSourceReplayLocaleResult {
  readonly locale: string;
  readonly keyDrift: FormatJsTranslationKeyDriftResult;
  readonly placeholderParity: FormatJsParityResult;
  readonly pairs: readonly FormatJsTranslationSourceReplayPair[];
}

export interface FormatJsTranslationSourceReplayResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly locales: readonly FormatJsTranslationSourceReplayLocaleResult[];
}

function sameLocation(
  left: FormatJsMessageObservation['location'] | FormatJsTranslation['location'] | undefined,
  right: FormatJsMessageObservation['location'] | FormatJsTranslation['location'] | undefined,
): boolean {
  return (
    !!left &&
    !!right &&
    left.file === right.file &&
    left.line === right.line &&
    left.column === right.column
  );
}

/**
 * Composes the existing bounded comparators. A pair is current-compatible only
 * when catalog and parser inventories are complete and agree on both locations.
 */
export function compareFormatJsTranslationSourceReplay(
  input: FormatJsTranslationSourceReplayInput,
): FormatJsTranslationSourceReplayResult {
  if (input.targets.length > 256) throw new Error('invalid input');
  const locales = new Set<string>();
  const results = input.targets.map((target) => {
    if (locales.has(target.locale)) throw new Error('duplicate locale');
    locales.add(target.locale);
    const keyDrift = compareFormatJsTranslationKeyDrift({
      source: input.source,
      translations: [{ locale: target.locale, messages: target.messages }],
    });
    const requiredMessageIds = input.source.messages.map(({ id }) => id);
    const placeholderParity = compareFormatJsPlaceholders({
      targetLocale: target.locale,
      source: input.sourceObservations,
      target: target.observations,
      requiredMessageIds,
      sourceComplete: input.sourceComplete,
      targetComplete: target.complete,
    });
    const driftById = new Map(
      keyDrift.diagnostics.map((diagnostic) => [diagnostic.messageId, diagnostic.code]),
    );
    const parityById = new Map<string, FormatJsParityResult['diagnostics'][number][]>();
    for (const diagnostic of placeholderParity.diagnostics) {
      const current = parityById.get(diagnostic.messageId) ?? [];
      current.push(diagnostic);
      parityById.set(diagnostic.messageId, current);
    }
    const sourceById = new Map<string, FormatJsDefaultMessage>(
      input.source.messages.map((message) => [message.id, message]),
    );
    const targetById = new Map<string, FormatJsTranslation>(
      target.messages.map((message) => [message.id, message]),
    );
    const sourceObsById = new Map<string, FormatJsMessageObservation>(
      input.sourceObservations.map((observation) => [observation.id, observation]),
    );
    const targetObsById = new Map<string, FormatJsMessageObservation>(
      target.observations.map((observation) => [observation.id, observation]),
    );
    const ids: string[] = [...new Set([...sourceById.keys(), ...targetById.keys()])].sort();
    const pairs = ids.flatMap((messageId): FormatJsTranslationSourceReplayPair[] => {
      const translation = targetById.get(messageId);
      if (!translation) return [];
      const source = sourceById.get(messageId);
      const sourceObservation = sourceObsById.get(messageId);
      const targetObservation = targetObsById.get(messageId);
      const locationMatches =
        !!source &&
        !!sourceObservation &&
        !!targetObservation &&
        sameLocation(source.location, sourceObservation.location) &&
        sameLocation(translation.location, targetObservation.location);
      const driftCode = driftById.get(messageId);
      const parityDiagnostics = parityById.get(messageId) ?? [];
      const unavailable =
        !input.sourceComplete ||
        !target.complete ||
        !source ||
        !sourceObservation ||
        !targetObservation ||
        parityDiagnostics.some(
          ({ code }) =>
            code === 'unknown-message' ||
            code === 'syntax-unavailable' ||
            code === 'unsupported-syntax',
        ) ||
        driftCode === 'missing-source-digest' ||
        driftCode === 'incomplete-source-digest' ||
        driftCode === 'ambiguous-message-id';
      const stale = driftCode === 'stale-translation';
      const incompatible = parityDiagnostics.some(
        ({ code }) =>
          code === 'missing-argument' ||
          code === 'added-argument' ||
          code === 'argument-kind-changed' ||
          code === 'missing-message' ||
          code === 'missing-source-message',
      );
      const sourceRevision = stale ? 'stale' : unavailable ? 'unavailable' : 'current';
      const structuralMismatch = !locationMatches || incompatible;
      const placeholderParity = unavailable
        ? 'unavailable'
        : incompatible
          ? 'incompatible'
          : 'compatible';
      return [
        {
          locale: target.locale,
          messageId,
          sourceRevision,
          placeholderParity,
          evidence: unavailable
            ? 'unavailable'
            : structuralMismatch
              ? 'structurally-incompatible'
              : stale
                ? 'stale'
                : 'current-compatible',
        },
      ];
    });
    return { locale: target.locale, keyDrift, placeholderParity, pairs };
  });
  return {
    validatorVersion: FORMATJS_TRANSLATION_SOURCE_REPLAY_VERSION,
    evidenceLevel: 'static_tool',
    locales: results.sort((a, b) => (a.locale < b.locale ? -1 : a.locale > b.locale ? 1 : 0)),
  };
}
