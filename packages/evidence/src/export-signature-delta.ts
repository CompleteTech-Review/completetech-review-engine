/** Compares caller-normalized single public call signatures without parsing source. */
export const EXPORT_SIGNATURE_DELTA_VERSION = '1.0.0';

export interface ExportSignatureLocation {
  readonly path: string;
  readonly line: number;
  readonly column: number;
}

export interface ExportSignatureObservation {
  readonly packageName: string;
  readonly entryPoint: string;
  readonly name: string;
  readonly namespace: 'type' | 'value';
  readonly resolution: 'single' | 'unresolved-reexport' | 'overloads';
  readonly parameters: readonly ('required' | 'optional' | 'rest')[];
  readonly declaration: ExportSignatureLocation;
}

export interface RequiredParameterAddedDiagnostic {
  readonly code: 'required-parameter-added';
  readonly packageName: string;
  readonly entryPoint: string;
  readonly name: string;
  readonly namespace: 'value';
  readonly beforeMinimumArity: number;
  readonly afterMinimumArity: number;
  readonly declaration: ExportSignatureLocation;
  readonly evidenceLevel: 'static_tool';
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const identityKey = (
  item: Pick<ExportSignatureObservation, 'packageName' | 'entryPoint' | 'name' | 'namespace'>,
) => JSON.stringify([item.packageName, item.entryPoint, item.name, item.namespace]);
const packagePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const entryPointPattern =
  /^(?:\.|\.\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*)(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*)$/;

function normalize(value: unknown): Map<string, ExportSignatureObservation> {
  if (!Array.isArray(value) || value.length > 10000) return invalid();
  const result = new Map<string, ExportSignatureObservation>();
  let parameterCount = 0;
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid();
    const item = raw as ExportSignatureObservation;
    if (
      typeof item.packageName !== 'string' ||
      item.packageName.length > 214 ||
      !packagePattern.test(item.packageName) ||
      typeof item.entryPoint !== 'string' ||
      item.entryPoint.length > 512 ||
      !entryPointPattern.test(item.entryPoint) ||
      typeof item.name !== 'string' ||
      !/^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/.test(item.name) ||
      (item.namespace !== 'type' && item.namespace !== 'value') ||
      !['single', 'unresolved-reexport', 'overloads'].includes(item.resolution) ||
      !Array.isArray(item.parameters) ||
      !item.declaration ||
      typeof item.declaration !== 'object' ||
      Array.isArray(item.declaration) ||
      typeof item.declaration.path !== 'string' ||
      item.declaration.path.length === 0 ||
      item.declaration.path.length > 512 ||
      !/^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_.@/-]+$/.test(item.declaration.path) ||
      !Number.isSafeInteger(item.declaration.line) ||
      item.declaration.line < 1 ||
      !Number.isSafeInteger(item.declaration.column) ||
      item.declaration.column < 1
    )
      return invalid();
    parameterCount += item.parameters.length;
    if (parameterCount > 100000 || item.parameters.length > 128) return invalid();
    if (item.parameters.some((parameter) => !['required', 'optional', 'rest'].includes(parameter)))
      return invalid();
    const clean: ExportSignatureObservation = {
      packageName: item.packageName,
      entryPoint: item.entryPoint,
      name: item.name,
      namespace: item.namespace,
      resolution: item.resolution,
      parameters: [...item.parameters],
      declaration: {
        path: item.declaration.path,
        line: item.declaration.line,
        column: item.declaration.column,
      },
    };
    const key = identityKey(clean);
    const previous = result.get(key);
    if (previous && JSON.stringify(previous) !== JSON.stringify(clean)) return invalid();
    result.set(key, clean);
  }
  return result;
}

function minimumArity(
  parameters: readonly ('required' | 'optional' | 'rest')[],
): number | undefined {
  if (parameters.includes('rest')) return undefined;
  let optionalSeen = false;
  let required = 0;
  for (const parameter of parameters) {
    if (parameter === 'optional') optionalSeen = true;
    else if (optionalSeen) return undefined;
    else required += 1;
  }
  return required;
}

/** Caller must authenticate and bind both inventories to the intended snapshots. */
export function diffExportSignatures(input: {
  readonly before: readonly ExportSignatureObservation[];
  readonly after: readonly ExportSignatureObservation[];
}): {
  readonly validatorVersion: typeof EXPORT_SIGNATURE_DELTA_VERSION;
  readonly diagnostics: readonly RequiredParameterAddedDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const before = normalize(input.before);
  const after = normalize(input.after);
  const diagnostics: RequiredParameterAddedDiagnostic[] = [];
  for (const key of [...before.keys()].sort(compare)) {
    const oldSignature = before.get(key)!;
    const newSignature = after.get(key);
    if (
      !newSignature ||
      oldSignature.namespace !== 'value' ||
      oldSignature.resolution !== 'single' ||
      newSignature.resolution !== 'single'
    )
      continue;
    const beforeMinimumArity = minimumArity(oldSignature.parameters);
    const afterMinimumArity = minimumArity(newSignature.parameters);
    if (
      beforeMinimumArity === undefined ||
      afterMinimumArity === undefined ||
      afterMinimumArity <= beforeMinimumArity
    )
      continue;
    diagnostics.push({
      code: 'required-parameter-added',
      packageName: newSignature.packageName,
      entryPoint: newSignature.entryPoint,
      name: newSignature.name,
      namespace: 'value',
      beforeMinimumArity,
      afterMinimumArity,
      declaration: newSignature.declaration,
      evidenceLevel: 'static_tool',
    });
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.packageName, b.packageName) ||
      compare(a.entryPoint, b.entryPoint) ||
      compare(a.name, b.name),
  );
  return { validatorVersion: EXPORT_SIGNATURE_DELTA_VERSION, diagnostics };
}
