import {
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';
import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';

/** Compares normalized menu-button popup semantics across a bounded source change. */
export const ARIA_MENU_BUTTON_POPUP_FIT_VERSION = '1.0.0';
export const ARIA_MENU_BUTTON_POPUP_FIT_RULE = 'aria/menu-button-popup-fit';
const MAX_DOCUMENTS = 200;
const MAX_NODES = 20_000;
const MAX_TOKENS = 20_000;
const MAX_CHARACTERS = 1_000_000;
const MAX_ITEMS = 1000;

export interface AriaMenuButtonPopupNode {
  readonly location: { readonly path: string; readonly line: number; readonly column?: number };
  readonly treeScope: string;
  readonly componentScope: string;
  readonly id?: string;
  readonly role?: string;
  readonly ariaHaspopup?: string;
  readonly ariaControls?: string;
  readonly dynamic?: boolean;
}
export interface AriaMenuButtonPopupDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaMenuButtonPopupNode[];
}
export interface AriaMenuButtonPopupFitInput {
  readonly base: readonly AriaMenuButtonPopupDocument[];
  readonly head: readonly AriaMenuButtonPopupDocument[];
  readonly changedFiles: readonly ChangedFile[];
}
export interface AriaMenuButtonPopupFitResult {
  readonly document: string;
  readonly treeScope: string;
  readonly componentScope: string;
  readonly token: string;
  readonly location: AriaMenuButtonPopupNode['location'];
  readonly targetLocation?: AriaMenuButtonPopupNode['location'];
  readonly declaredPopup: string;
  readonly actualRole?: string;
  readonly status: 'match' | 'mismatch' | 'inconclusive';
  readonly reason?:
    | 'dynamic-value'
    | 'ambiguous-target'
    | 'incomplete-scope'
    | 'unsupported-token'
    | 'target-role-unknown'
    | 'target-absent';
  readonly changed: boolean;
}
export interface AriaMenuButtonPopupFitObservation {
  readonly rule: typeof ARIA_MENU_BUTTON_POPUP_FIT_RULE;
  readonly location: AriaMenuButtonPopupNode['location'];
}
export interface AriaMenuButtonPopupFitMappings {
  readonly version: string;
  readonly rules: readonly AriaRuleMapping[];
}

function hasControl(value: string, allowWhitespace = false): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 127 || (code < 32 && !(allowWhitespace && [9, 10, 12, 13].includes(code))))
      return true;
  }
  return false;
}
const label = (x: unknown): x is string =>
  typeof x === 'string' && x.length > 0 && x.length <= 512 && !hasControl(x);
const attr = (x: unknown): x is string =>
  typeof x === 'string' && x.length <= 512 && !hasControl(x);
const reference = (x: unknown): x is string =>
  typeof x === 'string' && x.length <= 100_000 && !hasControl(x, true);
function invalid(): never {
  throw new Error('invalid normalized input');
}
function validLocation(x: unknown): x is AriaMenuButtonPopupNode['location'] {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const v = x as AriaMenuButtonPopupNode['location'];
  if (
    typeof v.path !== 'string' ||
    v.path.length > 512 ||
    !Number.isSafeInteger(v.line) ||
    v.line < 1 ||
    (v.column !== undefined && (!Number.isSafeInteger(v.column) || v.column < 1))
  )
    return false;
  try {
    repositoryRelativePath(v.path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}
function norm(x: string | undefined): string | undefined {
  if (x === undefined) return undefined;
  const y = x.trim().toLowerCase();
  return y && !/[\t\n\f\r ]/u.test(y) ? y : undefined;
}
function idKey(doc: string, n: AriaMenuButtonPopupNode): string {
  return JSON.stringify([doc, n.treeScope, n.componentScope, n.id]);
}

/** Uses caller-normalized static observations only; does not execute a DOM, parser, or checker. */
export function inspectAriaMenuButtonPopupFit(
  input: AriaMenuButtonPopupFitInput,
  provenance?: AriaExecutionProvenance,
  mappings?: AriaMenuButtonPopupFitMappings,
) {
  if (
    !input ||
    !Array.isArray(input.base) ||
    !Array.isArray(input.head) ||
    !Array.isArray(input.changedFiles) ||
    (provenance === undefined) !== (mappings === undefined)
  )
    invalid();
  const changed = indexChangedLines(input.changedFiles);
  let nodes = 0,
    tokens = 0,
    chars = 0;
  const validate = (docs: readonly AriaMenuButtonPopupDocument[]) => {
    if (docs.length > MAX_DOCUMENTS) invalid();
    const docIds = new Set<string>();
    for (const doc of docs) {
      if (
        !doc ||
        !label(doc.id) ||
        docIds.has(doc.id) ||
        typeof doc.complete !== 'boolean' ||
        typeof doc.dynamicContent !== 'boolean' ||
        !Array.isArray(doc.nodes)
      )
        invalid();
      docIds.add(doc.id);
      nodes += doc.nodes.length;
      if (nodes > MAX_NODES) invalid();
      for (const n of doc.nodes) {
        if (
          !n ||
          !label(n.treeScope) ||
          !label(n.componentScope) ||
          !validLocation(n.location) ||
          (n.id !== undefined && !label(n.id)) ||
          (n.role !== undefined && !attr(n.role)) ||
          (n.ariaHaspopup !== undefined && !attr(n.ariaHaspopup)) ||
          (n.ariaControls !== undefined && !reference(n.ariaControls)) ||
          (n.dynamic !== undefined && typeof n.dynamic !== 'boolean')
        )
          invalid();
        chars +=
          doc.id.length +
          n.treeScope.length +
          n.componentScope.length +
          n.location.path.length +
          (n.id?.length ?? 0) +
          (n.role?.length ?? 0) +
          (n.ariaHaspopup?.length ?? 0) +
          (n.ariaControls?.length ?? 0);
        if (chars > MAX_CHARACTERS) invalid();
      }
    }
  };
  validate(input.base);
  validate(input.head);
  if (provenance && mappings) mapAriaRuleEvidence(provenance, mappings, []);

  const baseIds = new Map<string, AriaMenuButtonPopupNode[]>();
  for (const doc of input.base)
    for (const n of doc.nodes)
      if (n.id !== undefined) {
        const key = idKey(doc.id, n);
        const bucket = baseIds.get(key) ?? [];
        bucket.push(n);
        baseIds.set(key, bucket);
      }
  const results: AriaMenuButtonPopupFitResult[] = [];
  const observations: AriaMenuButtonPopupFitObservation[] = [];
  for (const doc of input.head) {
    const ids = new Map<string, AriaMenuButtonPopupNode[]>();
    for (const n of doc.nodes)
      if (n.id !== undefined) {
        const key = idKey(doc.id, n);
        const bucket = ids.get(key) ?? [];
        bucket.push(n);
        ids.set(key, bucket);
      }
    for (const trigger of doc.nodes) {
      if (
        norm(trigger.role) !== 'button' ||
        trigger.ariaHaspopup === undefined ||
        trigger.ariaControls === undefined
      )
        continue;
      const declaration = norm(trigger.ariaHaspopup) ?? '';
      for (const token of trigger.ariaControls.split(/[\t\n\f\r ]+/u).filter(Boolean)) {
        if (++tokens > MAX_TOKENS || token.length > 512) invalid();
        const matches = ids.get(idKey(doc.id, { ...trigger, id: token })) ?? [];
        const located = { ...trigger.location };
        const target = matches.length === 1 ? matches[0] : undefined;
        let reason: AriaMenuButtonPopupFitResult['reason'];
        let status: AriaMenuButtonPopupFitResult['status'] = 'inconclusive';
        let actualRole: string | undefined;
        if (trigger.dynamic || doc.dynamicContent || target?.dynamic) reason = 'dynamic-value';
        else if (matches.length > 1) reason = 'ambiguous-target';
        else if (!doc.complete) reason = 'incomplete-scope';
        else if (!target) reason = 'target-absent';
        else if (declaration !== 'true' && declaration !== 'menu') reason = 'unsupported-token';
        else {
          actualRole = norm(target.role);
          if (!actualRole) reason = 'target-role-unknown';
          else status = actualRole === 'menu' ? 'match' : 'mismatch';
        }
        const targetChanged = target
          ? matchChange(changed, target.location.path, target.location.line) === 'changed_line'
          : false;
        const triggerChanged =
          matchChange(changed, trigger.location.path, trigger.location.line) === 'changed_line';
        const priorTargets = baseIds.get(idKey(doc.id, { ...trigger, id: token })) ?? [];
        const priorRole = priorTargets.length === 1 ? norm(priorTargets[0]?.role) : undefined;
        const targetRoleChanged = targetChanged && priorRole !== actualRole;
        const changedFinding = status === 'mismatch' && (targetRoleChanged || triggerChanged);
        const result: AriaMenuButtonPopupFitResult = {
          document: doc.id,
          treeScope: trigger.treeScope,
          componentScope: trigger.componentScope,
          token,
          location: located,
          ...(target ? { targetLocation: { ...target.location } } : {}),
          declaredPopup: declaration,
          ...(actualRole ? { actualRole } : {}),
          status,
          ...(reason ? { reason } : {}),
          changed: changedFinding,
        };
        results.push(result);
        if (changedFinding && observations.length < MAX_ITEMS)
          observations.push({
            rule: ARIA_MENU_BUTTON_POPUP_FIT_RULE,
            location: targetRoleChanged && target ? { ...target.location } : located,
          });
      }
    }
  }
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  results.sort((a, b) =>
    compare(
      JSON.stringify([
        a.document,
        a.treeScope,
        a.componentScope,
        a.location.path,
        a.location.line,
        a.token,
      ]),
      JSON.stringify([
        b.document,
        b.treeScope,
        b.componentScope,
        b.location.path,
        b.location.line,
        b.token,
      ]),
    ),
  );
  observations.sort((a, b) => compare(JSON.stringify(a.location), JSON.stringify(b.location)));
  const mapped =
    provenance && mappings ? mapAriaRuleEvidence(provenance, mappings, observations) : undefined;
  return {
    validatorVersion: ARIA_MENU_BUTTON_POPUP_FIT_VERSION,
    results,
    observations,
    ...(mapped
      ? { mappingVersion: mapped.mappingVersion, diagnostics: mapped.diagnostics }
      : { diagnostics: [] }),
  };
}
