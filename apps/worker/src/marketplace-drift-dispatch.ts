import { createHash } from 'node:crypto';
import { marketplaceDriftReport, type Proposal, type Reader } from './marketplace-drift-report.js';

export type MarketplaceDriftEffect = (effectId: string, proposal: Proposal) => Promise<void>;
export interface MarketplaceDriftDispatchOptions {
  readonly runId: string;
  readonly marketplace: Reader;
  readonly local: Reader;
  readonly quarantine: MarketplaceDriftEffect;
  readonly alert: MarketplaceDriftEffect;
}
export type MarketplaceDriftDispatchResult =
  | { readonly kind: 'unavailable'; readonly source: 'marketplace' | 'local' }
  | { readonly kind: 'busy' }
  | { readonly kind: 'complete'; readonly matched: number; readonly proposals: number }
  | {
      readonly kind: 'partial_failure';
      readonly matched: number;
      readonly proposals: number;
      readonly failed: readonly {
        readonly kind: 'quarantine' | 'alert';
        readonly effectId: string;
      }[];
    };

let active = false;

function effectIdentity(proposalId: string, kind: 'quarantine' | 'alert'): string {
  return createHash('sha256')
    .update(JSON.stringify(['marketplace-drift-effect-v1', proposalId, kind]))
    .digest('hex');
}

/** Reconcile one scheduler tick through injected, replay-safe local effect sinks. */
export async function dispatchMarketplaceDrift(
  options: MarketplaceDriftDispatchOptions,
): Promise<MarketplaceDriftDispatchResult> {
  if (active) return { kind: 'busy' };
  active = true;
  try {
    const report = await marketplaceDriftReport(options);
    if (report.kind === 'unavailable') return report;

    const failed: { kind: 'quarantine' | 'alert'; effectId: string }[] = [];
    for (const proposal of report.proposals) {
      if (proposal.quarantine) {
        const id = effectIdentity(proposal.id, 'quarantine');
        try {
          await options.quarantine(id, proposal);
        } catch {
          failed.push({ kind: 'quarantine', effectId: id });
        }
      }
      const id = effectIdentity(proposal.id, 'alert');
      try {
        await options.alert(id, proposal);
      } catch {
        failed.push({ kind: 'alert', effectId: id });
      }
    }
    if (failed.length)
      return {
        kind: 'partial_failure',
        matched: report.matched,
        proposals: report.proposals.length,
        failed,
      };
    return { kind: 'complete', matched: report.matched, proposals: report.proposals.length };
  } finally {
    active = false;
  }
}
