/** Static checks over caller-resolved landmark names and grouping evidence. */
export const ARIA_LANDMARK_LABELS_VERSION = '1.0.0';
const LIMIT = 1000;

export interface AriaLandmarkLabelInput {
  readonly role: string;
  readonly nameStatus: 'resolved' | 'missing' | 'indeterminate' | 'unavailable' | 'unsupported';
  readonly accessibleName: string;
  readonly namingEvidence: readonly {
    readonly kind: 'aria-label' | 'aria-labelledby' | 'host-language' | 'contents';
    readonly reference: string;
  }[];
  readonly document: string;
  readonly group: string;
  readonly location: { readonly path: string; readonly line: number; readonly column?: number };
  readonly equivalentRepeat?: string;
  readonly contentFingerprint?: string;
}

export interface AriaLandmarkLabelsInput {
  readonly mapping: {
    readonly version: string;
    readonly roles: readonly { readonly role: string; readonly wcag: readonly string[] }[];
  };
  readonly landmarks: readonly AriaLandmarkLabelInput[];
}

export interface AriaLandmarkLabelsDiagnostic {
  readonly code: 'duplicate_name' | 'unnamed_landmark' | 'unknown_role';
  readonly role: string;
  readonly name?: string;
  readonly locations: readonly {
    readonly path: string;
    readonly line: number;
    readonly column?: number;
  }[];
  readonly mapping: 'mapped' | 'unmapped';
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaLandmarkLabelsResult {
  readonly status: 'complete' | 'incomplete';
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaLandmarkLabelsDiagnostic[];
  readonly incompleteLandmarks: number;
  readonly evidenceCeiling: 'static_tool';
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value);
const token = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 256 &&
  !Array.from(value).some((character) => character.charCodeAt(0) < 32);
const validPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  !value.startsWith('/') &&
  !value.includes('\\') &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};

function sameLocation(
  a: AriaLandmarkLabelInput['location'],
  b: AriaLandmarkLabelInput['location'],
): number {
  return (
    (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
    a.line - b.line ||
    (a.column ?? 0) - (b.column ?? 0)
  );
}

/** Compare only caller-grouped landmarks in one document; no markup or name computation is performed. */
export function evaluateAriaLandmarkLabels(
  input: AriaLandmarkLabelsInput,
): AriaLandmarkLabelsResult {
  if (
    !input ||
    !input.mapping ||
    !token(input.mapping.version) ||
    !Array.isArray(input.mapping.roles) ||
    input.mapping.roles.length > LIMIT ||
    !Array.isArray(input.landmarks) ||
    input.landmarks.length > LIMIT
  )
    invalid();

  const mappings = new Map<string, readonly string[]>();
  for (const entry of input.mapping.roles) {
    if (
      !entry ||
      !identifier(entry.role) ||
      mappings.has(entry.role) ||
      !Array.isArray(entry.wcag) ||
      entry.wcag.length > 10 ||
      entry.wcag.some(
        (criterion) =>
          typeof criterion !== 'string' || !/^[1-4]\.[1-9][0-9]*\.[1-9][0-9]*$/.test(criterion),
      ) ||
      new Set(entry.wcag).size !== entry.wcag.length
    )
      invalid();
    mappings.set(entry.role, entry.wcag);
  }

  const landmarks: AriaLandmarkLabelInput[] = [];
  for (let i = 0; i < input.landmarks.length; i++) {
    if (!Object.hasOwn(input.landmarks, i)) invalid();
    const item = input.landmarks[i];
    if (item === undefined) throw new Error('invalid normalized input');
    if (
      !identifier(item.role) ||
      !['resolved', 'missing', 'indeterminate', 'unavailable', 'unsupported'].includes(
        item.nameStatus,
      ) ||
      typeof item.accessibleName !== 'string' ||
      item.accessibleName.length > 512 ||
      !token(item.document) ||
      !token(item.group) ||
      !item.location ||
      !validPath(item.location.path) ||
      !positive(item.location.line) ||
      (item.location.column !== undefined && !positive(item.location.column)) ||
      !Array.isArray(item.namingEvidence) ||
      item.namingEvidence.length > 20 ||
      item.namingEvidence.some(
        (evidence) =>
          !evidence ||
          !['aria-label', 'aria-labelledby', 'host-language', 'contents'].includes(evidence.kind) ||
          !token(evidence.reference),
      ) ||
      (item.nameStatus === 'resolved' &&
        (!item.accessibleName.trim() || item.namingEvidence.length === 0)) ||
      (item.nameStatus === 'missing' &&
        (item.accessibleName.trim() || item.namingEvidence.length !== 0)) ||
      (item.equivalentRepeat !== undefined && !token(item.equivalentRepeat)) ||
      (item.contentFingerprint !== undefined && !token(item.contentFingerprint)) ||
      (item.equivalentRepeat === undefined) !== (item.contentFingerprint === undefined)
    )
      invalid();
    landmarks.push(item);
  }

  const diagnostics: AriaLandmarkLabelsDiagnostic[] = [];
  let incompleteLandmarks = 0;
  const mapped = (role: string) => mappings.get(role);
  for (const item of landmarks) {
    const wcag = mapped(item.role);
    if (!wcag) {
      incompleteLandmarks++;
      diagnostics.push({
        code: 'unknown_role',
        role: item.role,
        locations: [item.location],
        mapping: 'unmapped',
        wcag: [],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    }
    if (item.nameStatus === 'missing')
      diagnostics.push({
        code: 'unnamed_landmark',
        role: item.role,
        locations: [item.location],
        mapping: wcag ? 'mapped' : 'unmapped',
        wcag: wcag ?? [],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    else if (item.nameStatus !== 'resolved') incompleteLandmarks++;
  }

  const groups = new Map<string, AriaLandmarkLabelInput[]>();
  for (const item of landmarks) {
    if (item.nameStatus !== 'resolved') continue;
    const key = JSON.stringify([
      item.document,
      item.group,
      item.role,
      item.accessibleName.trim().replace(/\s+/g, ' ').toLowerCase(),
    ]);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const equivalent =
      group[0]?.role === 'navigation' &&
      group.every(
        (item) =>
          item.equivalentRepeat === group[0]?.equivalentRepeat &&
          item.contentFingerprint === group[0]?.contentFingerprint,
      ) &&
      group[0]?.equivalentRepeat !== undefined &&
      group[0]?.contentFingerprint !== undefined;
    if (equivalent) continue;
    const first = group[0]!;
    diagnostics.push({
      code: 'duplicate_name',
      role: first.role,
      name: first.accessibleName.trim().replace(/\s+/g, ' '),
      locations: group.map(({ location }) => location).sort(sameLocation),
      mapping: mapped(first.role) ? 'mapped' : 'unmapped',
      wcag: mapped(first.role) ?? [],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  }

  diagnostics.sort(
    (a, b) =>
      sameLocation(a.locations[0]!, b.locations[0]!) ||
      (a.code < b.code ? -1 : a.code > b.code ? 1 : 0) ||
      (a.role < b.role ? -1 : a.role > b.role ? 1 : 0),
  );
  return {
    status: incompleteLandmarks === 0 ? 'complete' : 'incomplete',
    mappingVersion: input.mapping.version,
    diagnostics,
    incompleteLandmarks,
    evidenceCeiling: 'static_tool',
  };
}
