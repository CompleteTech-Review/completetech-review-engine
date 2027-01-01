export interface AccessFirstScope {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly headSha: string;
}

export const PREVIEW_AXE_MAX_BYTES = 2_000_000;
const MAX_GROUPS = 1_000;
const MAX_NODES = 2_000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/;

export interface AdmittedAxePreview {
  readonly scope: AccessFirstScope;
  readonly target: string;
}
export interface AxeHeadBinding {
  readonly scope: AccessFirstScope;
  readonly complete: boolean;
}
/** Mapping is caller supplied from an independently checked preview node identity. */
export interface AxeNodeMapping {
  readonly group: 'violations' | 'passes' | 'incomplete' | 'inapplicable';
  readonly rule: string;
  readonly nodeIndex: number;
  readonly target: string;
}
export interface AxeNodeOutcome {
  readonly rule: string;
  readonly target: string | null;
  readonly outcome: 'failed' | 'passed' | 'inconclusive';
  readonly reason: 'unmapped' | 'conflicting-mapping' | 'unresolved-target' | null;
}
export interface AxeEvidenceObservation {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly headSha: string;
  readonly tool: 'axe-core';
  readonly tier: 1;
  readonly rule: string;
  readonly target: string;
  readonly outcome: 'failed' | 'passed';
  readonly source: 'test';
}
export interface PreviewAxeResult {
  readonly complete: boolean;
  readonly outcomes: readonly AxeNodeOutcome[];
  readonly evidence: readonly AxeEvidenceObservation[];
}

function sameScope(a: AccessFirstScope, b: AccessFirstScope): boolean {
  return (
    a.installationId === b.installationId &&
    a.repositoryId === b.repositoryId &&
    a.headSha === b.headSha
  );
}
function safeIdentity(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}
function cleanError(): Error {
  return new Error('invalid axe report input');
}

/** Reads synthetic axe JSON only; it never executes a browser or trusts report targets. */
export function readPreviewAxeReport(
  bytes: Uint8Array,
  preview: AdmittedAxePreview,
  head: AxeHeadBinding,
  mappings: readonly AxeNodeMapping[],
): PreviewAxeResult {
  try {
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength > PREVIEW_AXE_MAX_BYTES ||
      !preview ||
      !head ||
      !sameScope(preview.scope, head.scope) ||
      !safeIdentity(preview.target) ||
      !Array.isArray(mappings) ||
      mappings.length > MAX_NODES
    )
      throw cleanError();
    const report = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as Record<
      string,
      unknown
    >;
    if (!report || typeof report !== 'object' || Array.isArray(report)) throw cleanError();
    const groups = ['violations', 'passes', 'incomplete', 'inapplicable'] as const;
    let count = 0;
    const outcomes: AxeNodeOutcome[] = [];
    const evidence: AxeEvidenceObservation[] = [];
    const mapCounts = new Map<string, string[]>();
    for (const mapping of mappings) {
      if (
        !mapping ||
        !groups.includes(mapping.group) ||
        !safeIdentity(mapping.rule) ||
        !Number.isSafeInteger(mapping.nodeIndex) ||
        mapping.nodeIndex < 0 ||
        !safeIdentity(mapping.target)
      )
        throw cleanError();
      const key = `${mapping.group}\0${mapping.rule}\0${mapping.nodeIndex}`;
      mapCounts.set(key, [...(mapCounts.get(key) ?? []), mapping.target]);
    }
    for (const group of groups) {
      const rules = report[group] ?? [];
      if (!Array.isArray(rules)) throw cleanError();
      count += rules.length;
      if (count > MAX_GROUPS) throw cleanError();
      for (const rule of rules) {
        if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw cleanError();
        const ruleRecord = rule as Record<string, unknown>;
        if (!safeIdentity(ruleRecord.id) || !Array.isArray(ruleRecord.nodes)) throw cleanError();
        const id = ruleRecord.id;
        const nodes = ruleRecord.nodes;
        for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex++) {
          if (++count > MAX_NODES) throw cleanError();
          const node = nodes[nodeIndex];
          if (!node || typeof node !== 'object' || Array.isArray(node)) throw cleanError();
          const targets = mapCounts.get(`${group}\0${id}\0${nodeIndex}`) ?? [];
          const distinct = [...new Set(targets)];
          let target: string | null = null;
          let reason: AxeNodeOutcome['reason'] = null;
          if (distinct.length > 1) reason = 'conflicting-mapping';
          else if (distinct.length === 0) reason = 'unmapped';
          else if (distinct[0] !== preview.target) reason = 'unresolved-target';
          else target = distinct[0]!;
          const outcome =
            group === 'violations' ? 'failed' : group === 'passes' ? 'passed' : 'inconclusive';
          outcomes.push({ rule: id, target, outcome: reason ? 'inconclusive' : outcome, reason });
          if (target && (outcome === 'failed' || outcome === 'passed'))
            evidence.push({
              ...preview.scope,
              tool: 'axe-core',
              tier: 1,
              rule: id,
              target,
              outcome,
              source: 'test',
            });
        }
      }
    }
    return Object.freeze({
      complete: head.complete,
      outcomes: Object.freeze(outcomes),
      evidence: Object.freeze(evidence),
    });
  } catch {
    throw cleanError();
  }
}
