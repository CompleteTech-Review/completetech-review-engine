export interface AlertScope {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly headSha: string;
}
export interface AlertPage extends AlertScope {
  readonly alerts: readonly AlertObservation[];
  readonly next: string | null;
}
export interface AlertSource {
  read(scope: AlertScope, cursor: string | null, signal?: AbortSignal): Promise<AlertPage>;
}
interface AlertObservation extends AlertScope {
  readonly alertNumber: number;
  readonly toolId: string;
  readonly ruleId: string;
  readonly message: string;
  readonly severity: 'error' | 'warning' | 'note' | 'none';
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
}

export interface AlertInventoryItem {
  readonly number: number;
  readonly ruleId: string;
}

export interface CodeScanningInstance {
  readonly commitSha: string;
  readonly ruleId: string;
  readonly location: {
    readonly path: string;
    readonly startLine: number;
    readonly endLine: number;
  };
  readonly message: string;
  readonly severity: 'error' | 'warning' | 'note' | 'none';
}

export interface CodeScanningInstancePage {
  readonly instances: readonly CodeScanningInstance[];
  readonly next: string | null;
}

export interface SingleRepositorySecurityGrant {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly security: 'read';
}

export type AlertInstanceExchange = (
  grant: SingleRepositorySecurityGrant,
  alertNumber: number,
  cursor: string | null,
  signal?: AbortSignal,
) => Promise<CodeScanningInstancePage>;

interface Continuation {
  readonly version: 1;
  readonly installationId: number;
  readonly repositoryId: number;
  readonly headSha: string;
  readonly inventoryIndex: number;
  readonly alertNumber: number;
  readonly upstream: string | null;
  readonly pages: number;
}

const maxPages = 100;
const maxInstances = 20_000;
const safeCursor = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 1024 &&
  [...value].every((character) => {
    const code = character.charCodeAt(0);
    return code >= 0x20 && code !== 0x7f;
  });
const validSha = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const encode = (value: Continuation): string =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

function decode(value: string): Continuation | null {
  if (value.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    const state = parsed as Partial<Continuation>;
    if (
      state.version !== 1 ||
      !Number.isSafeInteger(state.installationId) ||
      !Number.isSafeInteger(state.repositoryId) ||
      !validSha(state.headSha) ||
      !Number.isSafeInteger(state.inventoryIndex) ||
      state.inventoryIndex! < 0 ||
      !Number.isSafeInteger(state.alertNumber) ||
      state.alertNumber! < 1 ||
      (state.upstream !== null && !safeCursor(state.upstream)) ||
      !Number.isSafeInteger(state.pages) ||
      state.pages! < 1 ||
      state.pages! > maxPages
    )
      return null;
    return state as Continuation;
  } catch {
    return null;
  }
}

/** Adapts injected per-alert instance pages to evidence's structural AlertSource contract. */
export function createAlertInstanceSource(input: {
  readonly inventory: readonly AlertInventoryItem[];
  readonly toolByRule: Readonly<Record<string, string>>;
  readonly exchange: AlertInstanceExchange;
}): AlertSource {
  const inventory = Object.freeze(input.inventory.map((item) => Object.freeze({ ...item })));
  const toolByRule = Object.freeze({ ...input.toolByRule });
  if (!Array.isArray(input.inventory) || !input.exchange || typeof input.exchange !== 'function')
    throw new TypeError('Invalid alert instance source input');
  const numbers = new Set<number>();
  for (const alert of inventory) {
    if (
      !Number.isSafeInteger(alert.number) ||
      alert.number < 1 ||
      !alert.ruleId ||
      numbers.has(alert.number)
    )
      throw new TypeError('Invalid alert inventory');
    numbers.add(alert.number);
  }

  return {
    async read(scope: AlertScope, cursor: string | null, signal?: AbortSignal): Promise<AlertPage> {
      const state =
        cursor === null
          ? {
              version: 1 as const,
              installationId: scope.installationId,
              repositoryId: scope.repositoryId,
              headSha: scope.headSha,
              inventoryIndex: 0,
              alertNumber: inventory[0]?.number ?? 0,
              upstream: null,
              pages: 0,
            }
          : decode(cursor);
      if (inventory.length === 0 && cursor === null) return { ...scope, alerts: [], next: null };
      if (
        !state ||
        state.installationId !== scope.installationId ||
        state.repositoryId !== scope.repositoryId ||
        state.headSha !== scope.headSha ||
        state.inventoryIndex >= inventory.length ||
        inventory[state.inventoryIndex]?.number !== state.alertNumber
      )
        throw new TypeError('Invalid or out-of-scope alert continuation');
      if (signal?.aborted)
        throw signal.reason ?? new DOMException('The operation was aborted', 'AbortError');

      let index = state.inventoryIndex;
      let upstream = state.upstream;
      let pages = state.pages;
      let next: string | null = null;
      const alerts: AlertPage['alerts'][number][] = [];
      let traversed = 0;
      while (index < inventory.length && traversed < maxPages) {
        const item = inventory[index]!;
        const page = await input.exchange(
          Object.freeze({
            installationId: scope.installationId,
            repositoryId: scope.repositoryId,
            security: 'read',
          }),
          item.number,
          upstream,
          signal,
        );
        if (signal?.aborted)
          throw signal.reason ?? new DOMException('The operation was aborted', 'AbortError');
        traversed++;
        pages++;
        if (
          !page ||
          !Array.isArray(page.instances) ||
          (page.next !== null && !safeCursor(page.next))
        )
          throw new TypeError('Malformed alert instance page');
        if (pages > maxPages) throw new TypeError('Alert instance traversal limit exceeded');
        for (const instance of page.instances) {
          if (alerts.length >= maxInstances)
            throw new TypeError('Alert instance page limit exceeded');
          if (
            !instance ||
            !validSha(instance.commitSha) ||
            instance.ruleId !== item.ruleId ||
            !instance.location ||
            typeof instance.location.path !== 'string' ||
            !Number.isSafeInteger(instance.location.startLine) ||
            instance.location.startLine < 1 ||
            !Number.isSafeInteger(instance.location.endLine) ||
            instance.location.endLine < instance.location.startLine ||
            typeof instance.message !== 'string' ||
            !['error', 'warning', 'note', 'none'].includes(instance.severity)
          )
            throw new TypeError('Malformed alert instance');
          const toolId = toolByRule[instance.ruleId];
          if (typeof toolId !== 'string' || !toolId.trim())
            throw new TypeError('Missing tool mapping for alert rule');
          alerts.push(
            Object.freeze({
              ...scope,
              headSha: instance.commitSha,
              alertNumber: item.number,
              toolId,
              ruleId: instance.ruleId,
              message: instance.message,
              severity: instance.severity,
              path: instance.location.path,
              startLine: instance.location.startLine,
              endLine: instance.location.endLine,
            }),
          );
        }
        if (page.next !== null) {
          if (page.next === upstream || pages >= maxPages) {
            next =
              cursor ??
              encode({
                ...state,
                inventoryIndex: index,
                alertNumber: item.number,
                upstream,
                pages,
              });
            break;
          }
          upstream = page.next;
          next = encode({
            ...state,
            inventoryIndex: index,
            alertNumber: item.number,
            upstream,
            pages,
          });
          break;
        }
        index++;
        upstream = null;
        pages = 0;
        if (index < inventory.length) {
          if (traversed >= maxPages) {
            next = encode({
              ...state,
              inventoryIndex: index,
              alertNumber: inventory[index]!.number,
              upstream,
              pages,
            });
            break;
          }
          continue;
        }
      }
      return { ...scope, alerts: Object.freeze(alerts), next };
    },
  };
}
