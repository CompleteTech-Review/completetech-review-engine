import {
  assertProvenance,
  normalizeSarif,
  NormalizationError,
  type NormalizedSarif,
  type TrustedToolProvenance,
} from './sarif.js';

/** Identity supplied by a trusted ingress boundary, not by annotation contents. */
export interface CheckRunProvenance extends TrustedToolProvenance {
  readonly appId: number;
  readonly checkRunId: number;
}

/**
 * Normalize a bounded batch of check-run annotations. This adapter neither fetches
 * annotations nor establishes that a check ran. Results are deliberately not
 * countable until a separate trusted upload-correlation boundary exists.
 */
export function normalizeCheckAnnotations(
  annotations: unknown,
  provenance: CheckRunProvenance,
): {
  readonly checkRun: { readonly appId: number; readonly checkRunId: number };
  readonly countable: false;
  readonly evidence: NormalizedSarif;
} {
  assertProvenance(provenance);
  if (
    !Number.isSafeInteger(provenance.appId) ||
    provenance.appId < 1 ||
    !Number.isSafeInteger(provenance.checkRunId) ||
    provenance.checkRunId < 1
  )
    throw new NormalizationError('invalid_provenance');
  if (!Array.isArray(annotations) || annotations.length > 2000)
    throw new NormalizationError('invalid_sarif');
  let totalText = 0;
  const results = annotations.map((value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new NormalizationError('invalid_sarif');
    const a = value as Record<string, unknown>;
    const { start_line: startLine, end_line: endLine = startLine } = a;
    // Keep arbitrary objects and coercions out of the bounded SARIF document.
    if (
      typeof startLine !== 'number' ||
      !Number.isSafeInteger(startLine) ||
      startLine < 1 ||
      typeof endLine !== 'number' ||
      !Number.isSafeInteger(endLine) ||
      endLine < startLine ||
      typeof a.path !== 'string' ||
      a.path.length > 4096 ||
      typeof a.message !== 'string' ||
      a.message.length > 20_000
    )
      throw new NormalizationError('invalid_sarif');
    totalText += Buffer.byteLength(a.path) + Buffer.byteLength(a.message);
    if (totalText > 2 * 1024 * 1024) throw new NormalizationError('size_limit');
    let uri: string;
    try {
      uri = encodeURI(a.path).replace(/%25/g, '%2525');
    } catch {
      throw new NormalizationError('invalid_sarif');
    }
    const level =
      a.annotation_level === 'failure'
        ? 'error'
        : a.annotation_level === 'warning'
          ? 'warning'
          : a.annotation_level === 'notice'
            ? 'note'
            : null;
    if (!level) throw new NormalizationError('invalid_sarif');
    return {
      ruleId: 'check-run-annotation',
      level,
      message: { text: a.message },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: uri },
            region: { startLine, endLine },
          },
        },
      ],
    };
  });
  const document = {
    version: '2.1.0',
    runs: [
      { tool: { driver: { name: provenance.toolName, version: provenance.toolVersion } }, results },
    ],
  };
  const evidence = normalizeSarif(Buffer.from(JSON.stringify(document)), provenance);
  return Object.freeze({
    checkRun: Object.freeze({ appId: provenance.appId, checkRunId: provenance.checkRunId }),
    countable: false as const,
    evidence,
  });
}
